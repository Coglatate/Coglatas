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
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import quote

import review_batch_item
import select_review_batch
import pr_webhook_adapter
import native_review_decision
from apply_initial_issue import gh
from provision_minimum import fingerprint
from thread_attention_canary import REPO, REPO_ID

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts/label-classification'))
import apply_pr_classification
import pr_classification_event
REGISTRY = ROOT / '.github/labels/registry.json'
RULES = ROOT / 'scripts/label-classification/rules.json'
MAX_BODY = 1024 * 1024
MAX_PENDING = 10000
MAX_DELIVERIES = 50000
MAX_JOURNAL = 250000
# Two attention adapters emit at most a handful of records per delivery; this
# reserves room for intents, outcomes, cancellation and failure records.
JOURNAL_RESERVE_PER_DELIVERY = 16
MIN_FREE_BYTES = 64 * 1024 * 1024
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
        # GitHub signs the body, not the event header. Prefer recent signed
        # server timestamps when available; thread-resolution payloads can lack
        # one and must then rely on PR updated_at or scheduled repair.
        stamps = [pr['updated_at']]
        for field, key in (('review', 'submitted_at'), ('comment', 'updated_at')):
            obj = payload.get(field)
            if isinstance(obj, dict) and obj.get(key):
                stamps.append(obj[key])
        times = [datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).timestamp()
                 for value in stamps]
        clock = time.time() if now is None else now
        if any(value > clock for value in times):
            raise ValueError('event timestamp is in the future')
        signed_time = max(times)
        age = clock - signed_time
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
        db = sqlite3.connect(self.path.as_uri() + '?mode=rw', uri=True, timeout=10)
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
                    FOREIGN KEY(digest) REFERENCES deliveries(digest));
                    CREATE TABLE pr_projection (digest TEXT PRIMARY KEY, body TEXT NOT NULL,
                    projection_sha256 TEXT NOT NULL, FOREIGN KEY(digest) REFERENCES deliveries(digest));''')
        finally:
            db.close()

    def enqueue(self, digest, delivery_id, number, now, signed_at, projection=None):
        if not re.fullmatch(r'[0-9a-f]{64}', digest) or not re.fullmatch(r'[A-Za-z0-9-]{1,128}', delivery_id):
            raise ValueError('invalid delivery identifier')
        if shutil.disk_usage(self.path.parent).free < MIN_FREE_BYTES:
            raise RuntimeError('ledger disk space below safety threshold')
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            existing = db.execute('SELECT digest FROM deliveries WHERE digest=? OR delivery_id=?',
                                  (digest, delivery_id)).fetchall()
            if existing:
                if all(row[0] == digest for row in existing):
                    return False
                raise ValueError('delivery identifier collision')
            pending = db.execute("SELECT count(*) FROM deliveries WHERE status='pending'").fetchone()[0]
            if pending >= MAX_PENDING:
                raise RuntimeError('queue budget exhausted')
            if db.execute('SELECT count(*) FROM deliveries').fetchone()[0] >= MAX_DELIVERIES:
                raise RuntimeError('delivery storage budget exhausted')
            active = db.execute("SELECT count(*) FROM deliveries WHERE status IN ('pending','running')").fetchone()[0]
            entries = db.execute('SELECT count(*) FROM journal').fetchone()[0]
            if entries + (active + 1) * JOURNAL_RESERVE_PER_DELIVERY > MAX_JOURNAL:
                raise RuntimeError('insufficient reserved journal capacity')
            if not 0 <= now - signed_at <= MAX_AGE_SECONDS:
                raise ValueError('stale signed event')
            db.execute('INSERT INTO deliveries(digest,delivery_id,number,received,signed_at,status) VALUES (?,?,?,?,?,?)',
                       (digest, delivery_id, number, now, signed_at, 'pending'))
            if projection is not None:
                if projection.get('number') != number:
                    raise ValueError('projection identity mismatch')
                db.execute('INSERT INTO pr_projection VALUES (?,?,?)',
                           (digest, json.dumps(projection, sort_keys=True), fingerprint(projection)))
            return True

    def schedule_window(self, window, numbers, now, limit):
        """Atomically persist the window selection, cursor and queue entries."""
        if (type(window) is not int or window < 0 or type(limit) is not int or not 1 <= limit <= 5
                or not isinstance(numbers, list) or any(type(n) is not int or n <= 0 for n in numbers)
                or numbers != sorted(set(numbers))):
            raise ValueError('invalid scheduled inventory or budget')
        if shutil.disk_usage(self.path.parent).free < MIN_FREE_BYTES:
            raise RuntimeError('ledger disk space below safety threshold')
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            db.execute('CREATE TABLE IF NOT EXISTS schedule_cursor (id INTEGER PRIMARY KEY CHECK(id=1), cursor INTEGER NOT NULL, high_water INTEGER NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS schedule_windows (window INTEGER PRIMARY KEY, selected TEXT NOT NULL, cursor INTEGER NOT NULL, high_water INTEGER NOT NULL)')
            existing = db.execute('SELECT selected,cursor,high_water FROM schedule_windows WHERE window=?', (window,)).fetchone()
            if existing:
                selected = json.loads(existing[0])
                if (not isinstance(selected, list) or len(selected) > 5 or any(type(n) is not int or n <= 0 for n in selected)
                        or len(set(selected)) != len(selected)):
                    raise ValueError('persisted schedule window is invalid')
                for number in selected:
                    digest = hashlib.sha256(f'scheduled-review-v1:{window}:{number}'.encode('ascii')).hexdigest()
                    if db.execute('SELECT number FROM deliveries WHERE digest=?', (digest,)).fetchone() != (number,):
                        raise ValueError('persisted scheduled delivery is missing')
                return {'numbers': selected, 'inserted': 0, 'cursor': existing[1], 'highWater': existing[2]}
            last_window = db.execute('SELECT max(window) FROM schedule_windows').fetchone()[0]
            if last_window is not None and window <= last_window:
                raise ValueError('scheduled window moved backwards')
            if db.execute('SELECT count(*) FROM schedule_windows').fetchone()[0] >= MAX_DELIVERIES:
                raise RuntimeError('scheduled window storage budget exhausted')
            state = db.execute('SELECT cursor,high_water FROM schedule_cursor WHERE id=1').fetchone()
            cursor, high = state if state else (0, max(numbers, default=0))
            if type(cursor) is not int or type(high) is not int or not 0 <= cursor <= high:
                raise ValueError('invalid durable schedule cursor')
            eligible = [n for n in numbers if cursor < n <= high]
            if not eligible:
                cursor, high = 0, max(numbers, default=0)
                eligible = [n for n in numbers if n <= high]
            selected = eligible[:limit]
            if selected:
                cursor = selected[-1]
            count = len(selected)
            pending = db.execute("SELECT count(*) FROM deliveries WHERE status='pending'").fetchone()[0]
            total = db.execute('SELECT count(*) FROM deliveries').fetchone()[0]
            active = db.execute("SELECT count(*) FROM deliveries WHERE status IN ('pending','running')").fetchone()[0]
            entries = db.execute('SELECT count(*) FROM journal').fetchone()[0]
            if (pending + count > MAX_PENDING or total + count > MAX_DELIVERIES
                    or entries + (active + count) * JOURNAL_RESERVE_PER_DELIVERY > MAX_JOURNAL):
                raise RuntimeError('scheduled batch exceeds ledger capacity')
            for number in selected:
                digest = hashlib.sha256(f'scheduled-review-v1:{window}:{number}'.encode('ascii')).hexdigest()
                db.execute('INSERT INTO deliveries(digest,delivery_id,number,received,signed_at,status) VALUES (?,?,?,?,?,?)',
                           (digest, f'schedule-{window}-{number}', number, now, now, 'pending'))
            db.execute('INSERT INTO schedule_windows VALUES (?,?,?,?)',
                       (window, json.dumps(selected), cursor, high))
            db.execute('INSERT INTO schedule_cursor VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor,high_water=excluded.high_water',
                       (cursor, high))
            return {'numbers': selected, 'inserted': count, 'cursor': cursor, 'highWater': high}

    def scheduled_window(self, window):
        with self.connect() as db:
            if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schedule_windows'").fetchone():
                return None
            row = db.execute('SELECT selected,cursor,high_water FROM schedule_windows WHERE window=?', (window,)).fetchone()
            if row is None:
                return None
            selected = json.loads(row[0])
            if (not isinstance(selected, list) or len(selected) > 5 or any(type(n) is not int or n <= 0 for n in selected)
                    or len(set(selected)) != len(selected)):
                raise ValueError('persisted schedule window is invalid')
            for number in selected:
                digest = hashlib.sha256(f'scheduled-review-v1:{window}:{number}'.encode('ascii')).hexdigest()
                if db.execute('SELECT number FROM deliveries WHERE digest=?', (digest,)).fetchone() != (number,):
                    raise ValueError('persisted scheduled delivery is missing')
            return {'numbers': selected, 'inserted': 0, 'cursor': row[1], 'highWater': row[2]}

    def projection(self, digest):
        with self.connect() as db:
            row = db.execute('SELECT body,projection_sha256 FROM pr_projection WHERE digest=?', (digest,)).fetchone()
        if row is None:
            return None
        value = json.loads(row[0])
        if fingerprint(value) != row[1]:
            raise ValueError('persisted PR projection changed')
        return value

    def require_projection_schema(self):
        # Existing ledgers lack this table. Do not acknowledge events when the
        # operator has enabled PR defaults against an incompatible ledger.
        with self.connect() as db:
            db.execute('SELECT digest,body,projection_sha256 FROM pr_projection LIMIT 0')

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
        self._record(digest, entry)

    def _record(self, digest, entry, *, standing=None):
        if shutil.disk_usage(self.path.parent).free < MIN_FREE_BYTES:
            raise RuntimeError('ledger disk space below safety threshold')
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if db.execute('SELECT count(*) FROM journal').fetchone()[0] >= MAX_JOURNAL:
                raise RuntimeError('journal storage budget exhausted')
            delivery = db.execute('SELECT status,number FROM deliveries WHERE digest=?', (digest,)).fetchone()
            if delivery is None or delivery[0] != 'running':
                raise RuntimeError('journal requires a running delivery')
            count = db.execute('SELECT count(*) FROM journal WHERE digest=?', (digest,)).fetchone()[0]
            if count >= JOURNAL_RESERVE_PER_DELIVERY:
                raise RuntimeError('delivery journal budget exhausted')
            if 'intentKind' in entry:
                existing = db.execute('SELECT entry FROM journal WHERE digest=?', (digest,))
                if any(json.loads(row[0]).get('intentKind') == entry['intentKind'] for row in existing):
                    raise ValueError('write intent already recorded for this delivery and kind')
            now = time.time()
            if standing is not None:
                starts, expires, limits = standing
                if not starts <= now < expires or delivery[1] != entry['number']:
                    raise ValueError('standing admission expired or does not match delivery')
                # All standing reservations count, including earlier policy epochs
                # and uncertain outcomes. Expiration never refunds a reservation.
                timestamps = [row[0] for row in db.execute(
                    """SELECT recorded FROM journal WHERE recorded >= ?
                       AND json_type(entry,'$.standingPolicySha256') = 'text'""",
                    (now - max(limits),))]
                if any(recorded > now for recorded in timestamps):
                    raise ValueError('clock precedes retained standing admission')
                if any(sum(recorded > now - seconds for recorded in timestamps) >= limit
                       for seconds, limit in limits.items()):
                    raise ValueError('standing operation quota exhausted')
            db.execute('INSERT INTO journal(digest,recorded,entry) VALUES (?,?,?)',
                       (digest, now, json.dumps(entry, sort_keys=True)))

    def record_intent(self, digest, kind, entry):
        self.record(digest, {**entry, 'intentKind': kind})

    def record_standing_intent(self, digest, kind, entry, *, policy_sha256, number,
                               starts, expires, limits):
        """Atomically retain one admitted POST against the shared rolling limits.

        The caller authenticates and pins the policy, validates the full operation,
        and rechecks revocation and writer exclusion independently before POST.
        """
        if (not isinstance(policy_sha256, str) or not re.fullmatch(r'[0-9a-f]{64}', policy_sha256)
                or not isinstance(kind, str) or not re.fullmatch(r'[a-z][a-z-]{0,39}', kind)
                or type(number) is not int or number < 1 or not isinstance(entry, dict)
                or type(starts) is not int or type(expires) is not int or not 0 <= starts < expires
                or not isinstance(limits, dict) or set(limits) != {900, 3600, 86400}
                or any(type(window) is not int or type(limit) is not int or limit < 1
                       for window, limit in limits.items())
                or not limits[900] <= limits[3600] <= limits[86400]):
            raise ValueError('invalid standing admission policy')
        self._record(digest, {**entry, 'number': number, 'intentKind': 'standing:' + kind,
                              'standingPolicySha256': policy_sha256},
                     standing=(starts, expires, limits.copy()))
        return True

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


class PauseActive(ValueError):
    pass


def check_pause(path):
    if not path.is_absolute() or not path.parent.is_dir():
        raise ValueError('pause path must have an existing absolute parent')
    try:
        path.stat()
    except FileNotFoundError:
        return
    raise PauseActive('operator pause is active')


class InstallationToken:
    """Mint narrowly scoped installation credentials without ambient gh auth."""
    PERMISSIONS = {'contents': 'read', 'issues': 'write', 'pull_requests': 'read',
                   'actions': 'read', 'variables': 'read'}
    OBSERVATION_PERMISSIONS = {'contents': 'read', 'pull_requests': 'read'}
    SCHEDULER_PERMISSIONS = {**OBSERVATION_PERMISSIONS, 'actions': 'read', 'variables': 'read'}

    def __init__(self, jwt_file, installation_id, run=subprocess.run, *, observation_only=False,
                 scheduled_read_only=False):
        self.jwt_file = Path(jwt_file)
        if not self.jwt_file.is_absolute() or type(installation_id) is not int or installation_id <= 0:
            raise ValueError('absolute App JWT path and installation ID required')
        self.installation_id, self.run, self.token, self.expiry = installation_id, run, None, 0
        if scheduled_read_only:
            self.permissions = dict(self.SCHEDULER_PERMISSIONS)
        elif observation_only:
            self.permissions = dict(self.OBSERVATION_PERMISSIONS)
        else:
            self.permissions = dict(self.PERMISSIONS)

    def api(self, token, args, payload=None):
        env = dict(os.environ, GH_TOKEN=token, GH_HOST='github.com', GH_PROMPT_DISABLED='1')
        env.pop('GITHUB_TOKEN', None)
        result = self.run(['gh', 'api', *args], input=payload, text=True, encoding='utf-8',
                          capture_output=True, timeout=30, check=True, env=env)
        return json.loads(result.stdout)

    def ensure(self, now=None):
        now = time.time() if now is None else now
        if self.token is None or self.expiry - now < 120:
            jwt = self.jwt_file.read_text(encoding='utf-8').strip()
            if len(jwt) > 16384 or not re.fullmatch(r'[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+', jwt):
                raise ValueError('invalid App JWT')
            payload = json.dumps({'repository_ids': [REPO_ID], 'permissions': self.permissions})
            issued = self.api(jwt, ['--method', 'POST', f'app/installations/{self.installation_id}/access_tokens',
                                    '--input', '-'], payload)
            permissions = issued.get('permissions')
            allowed = {**self.permissions, 'metadata': 'read'}
            if (not isinstance(permissions, dict) or any(permissions.get(k) != v for k, v in self.permissions.items())
                    or any(allowed.get(k) != v for k, v in permissions.items())):
                raise ValueError('installation token permission scope mismatch')
            token = issued.get('token')
            if not isinstance(token, str) or not token or any(c.isspace() for c in token):
                raise ValueError('installation token missing')
            expires = datetime.strptime(issued['expires_at'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).timestamp()
            if not 120 <= expires - now <= 3660:
                raise ValueError('installation token expiry invalid')
            response = self.api(token, ['installation/repositories?per_page=100'])
            repos = response.get('repositories')
            if (response.get('total_count') != 1 or not isinstance(repos, list) or len(repos) != 1
                    or repos[0].get('id') != REPO_ID or repos[0].get('full_name') != REPO):
                raise ValueError('installation token repository scope mismatch')
            self.token, self.expiry = token, expires
        # All subsequent adapters and revision reads inherit this explicit,
        # repository-scoped installation token, never ambient gh credentials.
        os.environ['GH_TOKEN'] = self.token
        os.environ['GH_HOST'] = 'github.com'
        os.environ['GH_PROMPT_DISABLED'] = '1'
        os.environ.pop('GITHUB_TOKEN', None)


class GuardedAPI:
    """Capture native identity sets and revalidate after durable intent."""
    def __init__(self, kind, raw, number, registry, before_post):
        self.kind, self.raw, self.number, self.registry, self.before_post = kind, raw, number, registry, before_post
        self.module = review_batch_item.threads if kind == 'threads' else review_batch_item.requests
        self.initial, self.initial_labels, self.intent = None, None, None

    def __getattr__(self, name):
        return getattr(self.raw, name)

    def _capture(self):
        return self.module.snapshot(self.raw, self.number), review_batch_item.threads.names(self.raw.labels(self.number))

    def _begin(self):
        if self.initial is None:
            self.initial, self.initial_labels = self._capture()

    def threads(self, number, cursor):
        self._begin()
        return self.raw.threads(number, cursor)

    def requests(self, number, cursor):
        self._begin()
        return self.raw.requests(number, cursor)

    def prepare_intent(self, entry):
        current, labels = self._capture()
        if self.initial is None or current != self.initial or labels != self.initial_labels:
            raise ValueError('native evidence or labels changed before intent')
        label = self.module.LABEL
        evidence = current['threads'] if self.kind == 'threads' else current['requests']
        count = sum(not resolved for _, resolved in evidence) if self.kind == 'threads' else len(evidence)
        count_field = 'unresolvedThreads' if self.kind == 'threads' else 'requests'
        if (entry.get('nodeId') != current['id'] or entry.get('head') != current['head']
                or entry.get('beforeLabels') != labels or entry.get(count_field) != count or count < 1
                or entry.get('intendedAdditions') != [label]):
            raise ValueError('intent does not match complete native evidence')
        body = json.dumps({'kind': self.kind, 'snapshot': current, 'labels': labels},
                          sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
        self.intent = (current, labels)
        return hashlib.sha256(body).hexdigest()

    def _write(self, number, method):
        if number != self.number or self.intent is None:
            raise ValueError('durable intent missing')
        intent, self.intent = self.intent, None
        try:
            current, labels = self._capture()
            if (current, labels) != intent:
                raise ValueError('native evidence or labels changed after intent')
            desired = next(x for x in self.registry['labels'] if x['name'] == self.module.LABEL)
            policy = self.registry['namespacePolicies'][desired['namespace']]
            definition = self.raw.definition() if self.kind == 'threads' else self.raw.request_definition()
            if (not review_batch_item.active(self.registry, self.module.LABEL)
                    or not isinstance(definition, dict) or definition.get('name') != self.module.LABEL
                    or not isinstance(definition.get('color'), str)
                    or definition['color'].upper() != policy['color'].upper()
                    or definition.get('description') != desired['description']):
                raise ValueError('live label policy or metadata changed')
            self.before_post(self.kind)
        except Exception:
            self.before_post(self.kind, cancelled=True)
            raise
        getattr(self.raw, method)(number)

    def add(self, number):
        self._write(number, 'add')

    def add_request_attention(self, number):
        self._write(number, 'add_request_attention')


def process_one(ledger, pause, apply, revision=verify_revision, process=review_batch_item.process, now=None,
                token_provider=None, thread_api=None, request_api=None, writer_gate=None, pr_apply=False, pr_api=gh,
                native_observe=False, native_reader=native_review_decision.read_snapshot,
                classify_apply=False, classifier_api=None):
    """Run one claimed delivery; interrupted or uncertain writes block its PR."""
    if (apply or pr_apply or native_observe or classify_apply) and token_provider is None:
        raise ValueError('explicit restricted installation-token provider required')
    if (apply or pr_apply or classify_apply) and writer_gate is None:
        raise ValueError('external-writer gate required for writes')
    try:
        check_pause(pause)
    except PauseActive:
        return False  # Leave the delivery pending until the operator resumes.
    item = ledger.claim(time.time() if now is None else now)
    if not item:
        return False
    digest, number = item
    write_started = False
    attention_intents = {}
    try:
        check_pause(pause)
        if apply or pr_apply or native_observe or classify_apply:
            token_provider.ensure()
        if apply or pr_apply:
            writer_gate()
        commit = revision()
        raw_registry = REGISTRY.read_bytes()
        registry = json.loads(raw_registry)
        registry_hash = hashlib.sha256(raw_registry).hexdigest()
        if native_observe:
            # Deliveries are authenticated triggers only. State is obtained
            # from GitHub; no event action or payload text asserts a decision.
            first = native_reader(number)
            second = native_reader(number)
            check_pause(pause)
            token_provider.ensure()
            if revision() != commit or hashlib.sha256(REGISTRY.read_bytes()).hexdigest() != registry_hash:
                raise ValueError('trusted policy revision changed during native observation')
            result = native_review_decision.project(first, second)
            ledger.record(digest, {'event': 'native-review-observation', 'number': number,
                                   'head': second['headRefOid'], 'status': result['status'],
                                   'proposedLabel': result['proposedLabel'], 'mainSha': commit,
                                   'registryFileSha256': registry_hash})
        if pr_apply:
            projection = ledger.projection(digest)
            if projection is not None and projection.get('action') in ('opened', 'ready_for_review'):
                if projection.get('number') != number:
                    raise ValueError('delivery projection identity mismatch')
                def guard_revision(expected):
                    token_provider.ensure()
                    writer_gate()
                    return (revision() == expected and
                            hashlib.sha256(REGISTRY.read_bytes()).hexdigest() == registry_hash)
                def paused():
                    try:
                        check_pause(pause)
                        return False
                    except ValueError:
                        return True
                def record_initial(entry):
                    nonlocal write_started
                    ledger.record_intent(digest, 'initial-pr', {'deliverySha256': digest, 'kind': 'initial-pr', **entry})
                    write_started = True
                result = pr_webhook_adapter.reconcile_pr_event(
                    pr_api, registry, projection, expected_main=commit,
                    expected_registry=fingerprint(registry), revision_is_current=guard_revision,
                    paused=paused, record_intent=record_initial, apply=True,
                    now=None if now is None else datetime.fromtimestamp(now, timezone.utc))
                ledger.record(digest, {'event': 'initial-pr-result', 'status': result['status']})
                if result['status'] in ('write-or-verification-unknown', 'postcondition-drift'):
                    ledger.finish(digest, 'uncertain')
                    return True
        if classify_apply:
            projection = ledger.projection(digest)
            if projection is not None:
                if projection.get('number') != number:
                    raise ValueError('delivery projection identity mismatch')
                raw_rules = RULES.read_bytes()
                rules = json.loads(raw_rules)
                rules_hash = hashlib.sha256(raw_rules).hexdigest()
                def classification_revision(expected):
                    token_provider.ensure()
                    writer_gate()
                    return (revision() == expected and
                            hashlib.sha256(REGISTRY.read_bytes()).hexdigest() == registry_hash and
                            hashlib.sha256(RULES.read_bytes()).hexdigest() == rules_hash)
                def classification_paused():
                    try:
                        check_pause(pause)
                        return False
                    except ValueError:
                        return True
                def record_classification(entry):
                    nonlocal write_started
                    ledger.record_intent(digest, 'pr-classification', {
                        'deliverySha256': digest, 'eventSha256': fingerprint(projection),
                        'kind': 'pr-classification', **entry})
                    write_started = True
                result = pr_classification_event.reconcile_projection(
                    classifier_api or apply_pr_classification.GitHub(), registry, rules, projection,
                    event_evidence=pr_webhook_adapter.classification_event_evidence, expected_main=commit,
                    revision_is_current=classification_revision, paused=classification_paused,
                    record_intent=record_classification, apply=True,
                    now=None if now is None else datetime.fromtimestamp(now, timezone.utc))
                ledger.record(digest, {'event': 'pr-classification-result', 'status': result['status']})
                if result['status'] in ('write-outcome-uncertain', 'postcondition-drift'):
                    ledger.finish(digest, 'uncertain')
                    return True
        def before_post(kind, cancelled=False):
            if cancelled:
                ledger.record(digest, {'event': 'write-cancelled-before-post', 'kind': kind, 'number': number})
                attention_intents[kind] = False
                return
            check_pause(pause)
            if apply:
                token_provider.ensure()
                writer_gate()
            if revision() != commit or hashlib.sha256(REGISTRY.read_bytes()).hexdigest() != registry_hash:
                raise ValueError('trusted policy revision changed after intent')
            check_pause(pause)

        guards = {'threads': GuardedAPI('threads', thread_api or review_batch_item.threads.GitHub(),
                                        number, registry, before_post),
                  'requests': GuardedAPI('requests', request_api or review_batch_item.requests.RequestAPI(),
                                         number, registry, before_post)}

        def emit(entry):
            if entry.get('event') == 'before-write':
                kind = entry['kind']
                if kind in attention_intents:
                    raise ValueError('attention intent already retained for delivery')
                check_pause(pause)
                if revision() != commit or hashlib.sha256(REGISTRY.read_bytes()).hexdigest() != registry_hash:
                    raise ValueError('trusted policy revision changed')
                evidence_sha = guards[entry['kind']].prepare_intent(entry)
                # Commit before the adapter can POST; a DB failure stops the write.
                ledger.record_intent(digest, kind, {'commit': commit, 'registryFileSha256': registry_hash,
                                                   'evidenceSha256': evidence_sha, **entry})
                attention_intents[kind] = True
            else:
                ledger.record(digest, entry)
        failures = process(number, registry, apply, emit, thread_api=guards['threads'], request_api=guards['requests'])
        ledger.finish(digest, 'uncertain' if failures and (write_started or any(attention_intents.values())) else 'failed' if failures else 'done')
    except Exception as error:
        ledger.record(digest, {'event': 'worker-failure', 'errorClass': type(error).__name__})
        ledger.finish(digest, 'uncertain' if write_started or any(attention_intents.values()) else 'failed')
    return True


def handler_for(ledger, secret, installation_id, capture_pr=False, capture_classification=False):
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
                delivery = self.headers.get('X-GitHub-Delivery', '')
                if delivery.startswith('schedule-'):
                    raise ValueError('reserved delivery identifier')
                projection = None
                if (capture_pr or capture_classification) and self.headers.get('X-GitHub-Event') == 'pull_request':
                    payload = json.loads(body, object_pairs_hook=_no_duplicates)
                    initial = payload.get('action') in ('opened', 'ready_for_review')
                    classification = (capture_classification and
                                      payload.get('action') in pr_webhook_adapter.CLASSIFICATION_ACTIONS)
                    if (capture_pr and initial) or classification:
                        projection = pr_webhook_adapter.project_pr_event(
                            payload, classification=classification)
                ledger.enqueue(digest, delivery, number, time.time(), signed_at, projection)
                self.send_response(202)
            except ValueError:
                self.send_response(400)
            except (OSError, RuntimeError, sqlite3.Error):
                self.send_response(503)
            self.send_header('Connection', 'close')
            self.send_header('Content-Length', '0')
            self.end_headers()
    return Handler


def pr_writer_workflows(api):
    """Inventory known PR Actions writers before an overlapping operation."""
    paths, ids, total = set(), set(), None
    for page in range(1, 21):
        result = api.request([f'repos/{REPO}/actions/workflows?per_page=100&page={page}'])
        if not isinstance(result, dict) or not isinstance(result.get('workflows'), list):
            raise ValueError('workflow inventory is incomplete')
        rows, count = result['workflows'], result.get('total_count')
        if type(count) is not int or count < 0 or (total is not None and count != total):
            raise ValueError('workflow count changed')
        total = count
        for item in rows:
            if (not isinstance(item, dict) or type(item.get('id')) is not int or item['id'] in ids
                    or not isinstance(item.get('path'), str) or item['path'] in paths):
                raise ValueError('invalid or duplicate workflow identity')
            ids.add(item['id'])
            paths.add(item['path'])
        if len(rows) < 100:
            break
    else:
        raise ValueError('workflow page budget exhausted')
    if len(ids) != total:
        raise ValueError('workflow pagination incomplete')
    checked = {
        'initial-pr-triage-canary.yml': 'INITIAL_PR_CANARY_APPLY_ENABLED',
        'ordinary-pr-labels.yml': 'ORDINARY_PR_LABEL_WRITES_ENABLED',
    }
    installed = {}
    for workflow, switch in checked.items():
        path = f'.github/workflows/{workflow}'
        if path in paths:
            installed[workflow] = switch
        elif (ROOT / path).exists():
            raise ValueError(f'known PR Actions writer missing from workflow inventory: {workflow}')
    return installed


def external_writer_gate(api=None, *, include_initial_pr=False):
    """Fail closed if known Actions writers are enabled or have active runs.

    This is not an atomic distributed lock; independent operators and unknown
    integrations must also be disabled by deployment policy.
    """
    api = api or select_review_batch.GitHub()
    if type(include_initial_pr) is not bool:
        raise ValueError('invalid writer scope')
    if os.environ.get('REVIEW_EXTERNAL_WRITERS_DISABLED') != 'true':
        raise ValueError('external-writer acknowledgement missing')
    select_review_batch.count(api)  # Immutable repository identity and API budget.
    pr_workflows = pr_writer_workflows(api) if include_initial_pr else {}
    found, total = {}, None
    for page in range(1, 11):
        result = api.request([f'repos/{REPO}/actions/variables?per_page=100&page={page}'])
        if not isinstance(result, dict) or not isinstance(result.get('variables'), list):
            raise ValueError('variable inventory is incomplete')
        rows, page_total = result['variables'], result.get('total_count')
        if type(page_total) is not int or page_total < 0 or (total is not None and page_total != total):
            raise ValueError('variable count changed')
        total = page_total
        for item in rows:
            if not isinstance(item, dict) or not isinstance(item.get('name'), str) or item['name'] in found:
                raise ValueError('invalid or duplicate variable')
            found[item['name']] = item.get('value')
        if len(rows) < 100:
            break
    else:
        raise ValueError('variable page budget exhausted')
    if len(found) != total:
        raise ValueError('variable pagination incomplete')
    names = ['REVIEW_RECONCILIATION_ENABLED', 'REVIEW_THREAD_CANARY_ENABLED']
    names.extend(pr_workflows.values())
    for name in names:
        # Explicit repository values override any organization-level variable.
        if found.get(name) != 'false':
            raise ValueError('known Actions writer is not explicitly disabled')
    workflows = ['review-attention-reconciliation.yml', 'review-thread-canary.yml']
    workflows.extend(pr_workflows)
    for workflow in workflows:
        for status in ('queued', 'in_progress', 'waiting', 'requested', 'pending'):
            result = api.request([f'repos/{REPO}/actions/workflows/{workflow}/runs?status={status}&per_page=1'])
            if not isinstance(result, dict) or type(result.get('total_count')) is not int or result['total_count'] != 0:
                raise ValueError('known Actions writer has active or unknown runs')


def schedule_once(ledger, api, pause, gate, now, revision=verify_revision, limit=5):
    """Atomically add one durable keyset window to the fenced queue."""
    if gate is None:
        raise ValueError('external-writer gate required')
    check_pause(pause)
    gate()
    commit = revision()
    window = int(now) // 21600
    previous = ledger.scheduled_window(window)
    if previous is not None:
        return {**previous, 'window': window, 'observed': None}
    numbers = select_review_batch.collect(api)
    check_pause(pause)
    gate()
    if revision() != commit:
        raise ValueError('trusted main changed during selection')
    check_pause(pause)
    selected = ledger.schedule_window(window, numbers, now, limit)
    return {**selected, 'window': window, 'observed': len(numbers)}


def serve(ledger, secret, installation_id, pause, apply, port, token_provider=None,
          schedule=False, writer_gate=None, scheduler_api=None, pr_apply=False, native_observe=False,
          classify_apply=False):
    if not 1 <= port <= 65535:
        raise ValueError('invalid localhost port')
    if schedule and token_provider is None:
        raise ValueError('explicit restricted installation-token provider required for scheduling')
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
            completed_window = None
            while not stop.is_set():
                try:
                    window = int(time.time()) // 21600
                    if schedule and window != completed_window:
                        try:
                            check_pause(pause)
                        except PauseActive:
                            stop.wait(1)
                            continue
                        token_provider.ensure()
                        try:
                            schedule_once(ledger, scheduler_api or select_review_batch.GitHub(), pause,
                                          writer_gate, time.time())
                        except PauseActive:
                            stop.wait(1)
                            continue
                        completed_window = window
                    processed = process_one(ledger, pause, apply, token_provider=token_provider,
                                            writer_gate=writer_gate, pr_apply=pr_apply,
                                            native_observe=native_observe, classify_apply=classify_apply)
                except Exception as error:
                    worker_error.append(type(error).__name__)
                    stop.set()
                    server.shutdown()
                    return
                if not processed:
                    stop.wait(1)
        thread = threading.Thread(target=worker, daemon=True)
        server = HTTPServer(('127.0.0.1', port), handler_for(ledger, secret, installation_id,
                            capture_pr=pr_apply, capture_classification=classify_apply))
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
    schedule = os.environ.get('REVIEW_WEBHOOK_SCHEDULE_ENABLED') == 'true'
    pr_apply = os.environ.get('INITIAL_PR_WEBHOOK_APPLY') == 'true'
    native_observe = os.environ.get('NATIVE_REVIEW_WEBHOOK_OBSERVE') == 'true'
    classify_apply = os.environ.get('PR_CLASSIFICATION_WEBHOOK_APPLY') == 'true'
    if len(secret) < 32 or not re.fullmatch(r'[1-9][0-9]{0,18}', installation) or args.pause_file is None:
        raise ValueError('webhook secret, installation ID and pause file are required')
    check_pause(args.pause_file)
    provider = None
    writer_enabled = apply or pr_apply or classify_apply
    if writer_enabled or native_observe or schedule:
        jwt_path = os.environ.get('REVIEW_APP_JWT_FILE', '')
        if not jwt_path:
            raise ValueError('explicit App JWT file required for authenticated operation')
        provider = InstallationToken(jwt_path, int(installation),
                                     observation_only=native_observe and not (writer_enabled or schedule),
                                     scheduled_read_only=schedule and not writer_enabled)
        provider.ensure()  # Mint and verify before serving; never fall back to gh's ambient auth.
    def worker_gate():
        if pr_apply:
            external_writer_gate(include_initial_pr=True)
        else:
            external_writer_gate()
    gate = worker_gate if writer_enabled or schedule else None
    if gate:
        if os.environ.get('REVIEW_EXTERNAL_WRITERS_DISABLED') != 'true':
            raise ValueError('explicit external-writer disable acknowledgement required')
        gate()
    ledger = Ledger(args.ledger)
    if pr_apply or classify_apply:
        ledger.require_projection_schema()
    serve(ledger, secret, int(installation), args.pause_file, apply, args.port, provider,
          schedule=schedule, writer_gate=gate, pr_apply=pr_apply, native_observe=native_observe,
          classify_apply=classify_apply)


if __name__ == '__main__':
    main()
