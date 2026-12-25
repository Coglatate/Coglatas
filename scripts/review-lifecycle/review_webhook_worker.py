#!/usr/bin/env python3
"""Receive authenticated GitHub App webhooks and reconcile fresh PR attention.

The listener never runs PR code or treats payload text as policy. It stores only
bounded identity and a signed-body digest, and uses current native API evidence
to decide whether the separately gated attention adapters may add labels.
"""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
import re
import sqlite3
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import review_batch_item
from thread_attention_canary import REPO, REPO_ID

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = ROOT / '.github/labels/registry.json'
MAX_BODY = 1024 * 1024
MAX_PENDING = 10000
MAX_AGE_SECONDS = 600
EVENTS = {
    'pull_request': {'opened', 'reopened', 'synchronize', 'ready_for_review', 'converted_to_draft',
                     'review_requested', 'review_request_removed', 'closed'},
    'pull_request_review': {'submitted', 'dismissed', 'edited'},
    'pull_request_review_comment': {'created', 'edited', 'deleted'},
    'pull_request_review_thread': {'resolved', 'unresolved'},
}


def _no_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate JSON key')
        result[key] = value
    return result


def validate_delivery(body, signature, event, installation_id, secret, now=None):
    """Authenticate raw bytes first; only return repository-bound PR identity."""
    if not isinstance(secret, bytes) or len(secret) < 32 or not isinstance(body, bytes) or len(body) > MAX_BODY:
        raise ValueError('invalid webhook configuration or size')
    if not isinstance(signature, str) or not re.fullmatch(r'sha256=[0-9a-f]{64}', signature):
        raise ValueError('invalid signature')
    expected = 'sha256=' + hmac.new(secret, body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, expected):
        raise ValueError('invalid signature')
    if event not in EVENTS or type(installation_id) is not int or installation_id <= 0:
        raise ValueError('unsupported event or installation')
    try:
        payload = json.loads(body, object_pairs_hook=_no_duplicates,
                             parse_constant=lambda _: (_ for _ in ()).throw(ValueError('invalid JSON constant')))
        repo, installation, pr = payload['repository'], payload['installation'], payload['pull_request']
        number = pr['number']
        if (type(repo['id']) is not int or repo['id'] != REPO_ID or repo['full_name'] != REPO
                or type(installation['id']) is not int or installation['id'] != installation_id
                or type(number) is not int or not 0 < number <= 999999999
                or payload['action'] not in EVENTS[event]
                or (event == 'pull_request' and payload.get('number') != number)):
            raise ValueError('event identity or action mismatch')
        # All accepted webhook payloads contain the PR. Its server-produced
        # updated_at is signed in the body; an old or unavailable timestamp
        # fails closed and the scheduled repair can handle missed signals.
        signed_time = datetime.strptime(pr['updated_at'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).timestamp()
        age = (time.time() if now is None else now) - signed_time
        if age < 0 or age > MAX_AGE_SECONDS:
            raise ValueError('event timestamp is stale or future')
    except (KeyError, TypeError, json.JSONDecodeError, UnicodeDecodeError, RecursionError) as error:
        raise ValueError('invalid webhook body') from error
    # The header is not signed. It selects only a wake-up; no payload claim
    # authorizes a write, and the adapter fetches current native evidence.
    return number, hashlib.sha256(body).hexdigest(), signed_time


class Ledger:
    """Local durable queue; a write-start record is committed before the POST."""
    def __init__(self, path):
        self.path = Path(path)
        if not self.path.is_absolute() or not self.path.is_file():
            raise ValueError('an initialized absolute ledger path is required')

    @contextmanager
    def connect(self):
        db = sqlite3.connect(str(self.path), timeout=10)
        try:
            db.execute('PRAGMA synchronous=FULL')
            db.execute('PRAGMA foreign_keys=ON')
            with db:
                yield db
        finally:
            db.close()

    @staticmethod
    def initialize(path):
        path = Path(path)
        if not path.is_absolute() or not path.parent.is_dir():
            raise ValueError('ledger must have an existing absolute parent')
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.close(fd)
        db = sqlite3.connect(str(path))
        try:
            db.execute('PRAGMA synchronous=FULL')
            with db:
                db.executescript('''CREATE TABLE deliveries (
                    digest TEXT PRIMARY KEY, delivery_id TEXT UNIQUE NOT NULL,
                    number INTEGER NOT NULL, received REAL NOT NULL, signed_at REAL NOT NULL, status TEXT NOT NULL);
                    CREATE TABLE journal (id INTEGER PRIMARY KEY, digest TEXT NOT NULL,
                    recorded REAL NOT NULL, entry TEXT NOT NULL,
                    FOREIGN KEY(digest) REFERENCES deliveries(digest));''')
        finally:
            db.close()

    def enqueue(self, digest, delivery_id, number, now, signed_at):
        if not re.fullmatch(r'[0-9a-f]{64}', digest) or not re.fullmatch(r'[A-Za-z0-9-]{1,128}', delivery_id):
            raise ValueError('invalid delivery identifier')
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            existing = db.execute('SELECT digest FROM deliveries WHERE digest=? OR delivery_id=?',
                                  (digest, delivery_id)).fetchall()
            if existing:
                if all(row[0] == digest for row in existing):
                    return False
                raise ValueError('delivery identifier collision')
            if db.execute("SELECT count(*) FROM deliveries WHERE status='pending'").fetchone()[0] >= MAX_PENDING:
                raise RuntimeError('queue budget exhausted')
            if not 0 <= now - signed_at <= MAX_AGE_SECONDS:
                raise ValueError('stale signed event')
            db.execute('INSERT INTO deliveries VALUES (?,?,?,?,?,?)', (digest, delivery_id, number, now, signed_at, 'pending'))
            return True

    def claim(self, now):
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            db.execute("""UPDATE deliveries SET status='expired' WHERE status='pending'
                          AND (received < ? OR signed_at < ? OR received > ? OR signed_at > ?)""",
                       (now - MAX_AGE_SECONDS, now - MAX_AGE_SECONDS, now, now))
            row = db.execute("""SELECT digest,number FROM deliveries d WHERE status='pending'
                AND NOT EXISTS (SELECT 1 FROM deliveries x WHERE x.number=d.number
                                AND x.status IN ('running','uncertain')) ORDER BY received LIMIT 1""").fetchone()
            if row:
                db.execute("UPDATE deliveries SET status='running' WHERE digest=?", (row[0],))
            return row

    def record(self, digest, entry):
        with self.connect() as db:
            db.execute('INSERT INTO journal(digest,recorded,entry) VALUES (?,?,?)',
                       (digest, time.time(), json.dumps(entry, sort_keys=True)))

    def finish(self, digest, status):
        if status not in ('done', 'failed', 'uncertain'):
            raise ValueError('invalid final status')
        with self.connect() as db:
            if db.execute("UPDATE deliveries SET status=? WHERE digest=? AND status='running'",
                          (status, digest)).rowcount != 1:
                raise RuntimeError('delivery lost its claim')

    def interrupt_running(self):
        with self.connect() as db:
            db.execute("UPDATE deliveries SET status='uncertain' WHERE status='running'")


def verify_revision():
    local = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, capture_output=True, text=True,
                           timeout=30, check=True).stdout.strip()
    dirty = subprocess.run(['git', 'status', '--porcelain=v1', '--untracked-files=all'], cwd=ROOT,
                           capture_output=True, text=True, timeout=30, check=True).stdout
    result = subprocess.run(['gh', 'api', f'repos/{REPO}/git/ref/heads/main'], capture_output=True,
                            text=True, encoding='utf-8', timeout=30, check=True)
    remote = json.loads(result.stdout)['object']['sha']
    if dirty or not re.fullmatch(r'[0-9a-f]{40}', local) or local != remote:
        raise ValueError('trusted checkout is dirty or main revision changed')
    return local


def check_pause(path):
    if not path.is_absolute() or not path.parent.is_dir():
        raise ValueError('pause path must have an existing absolute parent')
    try:
        path.stat()
    except FileNotFoundError:
        return
    raise ValueError('operator pause is active')


def process_one(ledger, pause, apply, revision=verify_revision, process=review_batch_item.process, now=None):
    """Run one claimed delivery; interrupted or uncertain writes block its PR."""
    try:
        check_pause(pause)
    except ValueError:
        return False  # Leave the delivery pending until the operator resumes.
    item = ledger.claim(time.time() if now is None else now)
    if not item:
        return False
    digest, number = item
    write_started = False
    try:
        check_pause(pause)
        commit = revision()
        raw_registry = REGISTRY.read_bytes()
        registry = json.loads(raw_registry)
        registry_hash = hashlib.sha256(raw_registry).hexdigest()
        def emit(entry):
            nonlocal write_started
            if entry.get('event') == 'before-write':
                check_pause(pause)
                if revision() != commit or hashlib.sha256(REGISTRY.read_bytes()).hexdigest() != registry_hash:
                    raise ValueError('trusted policy revision changed')
                # Commit before the adapter can POST; a DB failure stops the write.
                ledger.record(digest, {'commit': commit, 'registryFileSha256': registry_hash, **entry})
                write_started = True
            else:
                ledger.record(digest, entry)
        failures = process(number, registry, apply, emit)
        ledger.finish(digest, 'uncertain' if failures and write_started else 'failed' if failures else 'done')
    except Exception as error:
        ledger.record(digest, {'event': 'worker-failure', 'errorClass': type(error).__name__})
        ledger.finish(digest, 'uncertain' if write_started else 'failed')
    return True


def handler_for(ledger, secret, installation_id):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass  # Do not persist payloads or untrusted request text.

        def do_POST(self):
            self.connection.settimeout(10)
            try:
                headers = ('Content-Length', 'X-Hub-Signature-256', 'X-GitHub-Event', 'X-GitHub-Delivery')
                if (self.path != '/github' or self.headers.get('Transfer-Encoding')
                        or any(len(self.headers.get_all(header, [])) != 1 for header in headers)):
                    raise ValueError('invalid request')
                length = self.headers.get('Content-Length', '')
                if not re.fullmatch(r'[0-9]{1,7}', length) or int(length) > MAX_BODY:
                    raise ValueError('invalid length')
                body = self.rfile.read(int(length))
                if len(body) != int(length):
                    raise ValueError('incomplete body')
                number, digest, signed_at = validate_delivery(body, self.headers.get('X-Hub-Signature-256'),
                                                              self.headers.get('X-GitHub-Event'), installation_id, secret)
                ledger.enqueue(digest, self.headers.get('X-GitHub-Delivery', ''), number, time.time(), signed_at)
                self.send_response(202)
            except ValueError:
                self.send_response(400)
            except (OSError, RuntimeError, sqlite3.Error):
                self.send_response(503)
            self.send_header('Connection', 'close')
            self.send_header('Content-Length', '0')
            self.end_headers()
    return Handler


def serve(ledger, secret, installation_id, pause, apply, port):
    if not 1 <= port <= 65535:
        raise ValueError('invalid localhost port')
    # A crash leaves the lock in place. An operator must verify no worker is
    # running before removing it, then inspect all uncertain entries.
    lock = Path(str(ledger.path) + '.worker-lock')
    fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    stop = threading.Event()
    worker_error = []
    try:
        ledger.interrupt_running()
        def worker():
            while not stop.is_set():
                try:
                    processed = process_one(ledger, pause, apply)
                except Exception as error:
                    worker_error.append(type(error).__name__)
                    stop.set()
                    server.shutdown()
                    return
                if not processed:
                    stop.wait(1)
        thread = threading.Thread(target=worker, daemon=True)
        server = HTTPServer(('127.0.0.1', port), handler_for(ledger, secret, installation_id))
        thread.start()
        try:
            server.serve_forever()
        finally:
            stop.set()
            thread.join()
            server.server_close()
        if worker_error:
            raise RuntimeError('review worker stopped: ' + worker_error[0])
    finally:
        lock.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ledger', type=Path, required=True)
    parser.add_argument('--init-ledger', action='store_true')
    parser.add_argument('--pause-file', type=Path)
    parser.add_argument('--port', type=int, default=8080)
    args = parser.parse_args()
    if args.init_ledger:
        Ledger.initialize(args.ledger)
        return
    secret = os.environ.get('REVIEW_WEBHOOK_SECRET', '').encode('utf-8')
    installation = os.environ.get('REVIEW_WEBHOOK_INSTALLATION_ID', '')
    apply = os.environ.get('REVIEW_WEBHOOK_APPLY') == 'true'
    if len(secret) < 32 or not re.fullmatch(r'[1-9][0-9]{0,18}', installation) or args.pause_file is None:
        raise ValueError('webhook secret, installation ID and pause file are required')
    check_pause(args.pause_file)
    serve(Ledger(args.ledger), secret, int(installation), args.pause_file, apply, args.port)


if __name__ == '__main__':
    main()
