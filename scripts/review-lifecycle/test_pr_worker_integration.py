import json
import hashlib
import hmac
import http.client
import sqlite3
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from http.server import HTTPServer
from pathlib import Path
from unittest.mock import patch

import review_webhook_worker as worker
from test_apply_initial_pr import FakeAPI, NOW, active_policy, fixture


class FakeToken:
    def ensure(self):
        pass


class InitialWorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        path = self.root / 'ledger.sqlite'
        worker.Ledger.initialize(path)
        self.ledger = worker.Ledger(path)
        self.pause = self.root / 'pause'
        self.registry = self.root / 'registry.json'
        self.registry.write_text(json.dumps(active_policy()), encoding='utf-8')
        self.event = fixture()
        self.now = NOW.timestamp()
        self.ledger.enqueue('a' * 64, 'delivery', 1, self.now, self.now, self.event)
        self.api = FakeAPI()

    def run_worker(self):
        with patch.object(worker, 'REGISTRY', self.registry):
            return worker.process_one(
                self.ledger, self.pause, False, revision=lambda: 'b' * 40,
                process=lambda *args, **kwargs: [], now=self.now,
                token_provider=FakeToken(), writer_gate=lambda: None, pr_apply=True, pr_api=self.api)

    def test_pr_writes_require_external_writer_gate(self):
        with self.assertRaises(ValueError):
            worker.process_one(self.ledger, self.pause, False, token_provider=FakeToken(),
                               pr_apply=True, pr_api=self.api, now=self.now)
        self.assertEqual(self.api.writes, 0)

    def test_native_observation_with_pr_write_retains_writer_gate_and_journal(self):
        calls = []
        snapshot = {'number': 1, 'state': 'OPEN', 'isDraft': False, 'headRefOid': 'a' * 40,
                    'updatedAt': self.event['pull_request']['updated_at'], 'reviewDecision': None}
        with patch.object(worker, 'REGISTRY', self.registry):
            self.assertTrue(worker.process_one(
                self.ledger, self.pause, False, revision=lambda: 'b' * 40,
                process=lambda *args, **kwargs: [], now=self.now, token_provider=FakeToken(),
                writer_gate=lambda: calls.append(1), pr_apply=True, pr_api=self.api,
                native_observe=True, native_reader=lambda number: dict(snapshot)))
        self.assertGreaterEqual(len(calls), 2)
        self.assertEqual(self.api.writes, 1)
        with self.ledger.connect() as db:
            status = db.execute('SELECT status FROM deliveries').fetchone()[0]
            entries = [json.loads(row[0]) for row in db.execute('SELECT entry FROM journal ORDER BY id')]
        self.assertEqual(status, 'done')
        self.assertTrue(any(entry.get('event') == 'native-review-observation' for entry in entries))
        self.assertTrue(any(entry.get('event') == 'write-started' for entry in entries))
        self.assertLessEqual(len(entries), worker.JOURNAL_RESERVE_PER_DELIVERY)

    def test_writer_gate_is_rechecked_after_intent(self):
        calls = []
        def gate():
            calls.append(1)
            if len(calls) >= 3:
                raise ValueError('other writer became active')
        with patch.object(worker, 'REGISTRY', self.registry):
            self.assertTrue(worker.process_one(
                self.ledger, self.pause, False, revision=lambda: 'b' * 40,
                process=lambda *args, **kwargs: [], now=self.now,
                token_provider=FakeToken(), writer_gate=gate, pr_apply=True, pr_api=self.api))
        self.assertEqual(self.api.writes, 0)
        with self.ledger.connect() as db:
            self.assertEqual(db.execute('SELECT status FROM deliveries').fetchone()[0], 'uncertain')

    def test_projection_survives_restart_and_is_bound_to_intent(self):
        self.ledger = worker.Ledger(self.ledger.path)
        self.assertTrue(self.run_worker())
        self.assertEqual(self.api.writes, 1)
        with self.ledger.connect() as db:
            status = db.execute('SELECT status FROM deliveries').fetchone()[0]
            entries = [json.loads(row[0]) for row in db.execute('SELECT entry FROM journal ORDER BY id')]
        self.assertEqual(status, 'done')
        intent = next(x for x in entries if x.get('event') == 'write-started')
        self.assertEqual(intent['deliverySha256'], 'a' * 64)
        self.assertEqual(intent['eventSha256'], worker.fingerprint(self.event))

    def test_uncertain_write_fences_following_delivery(self):
        self.api.uncertain = True
        self.assertTrue(self.run_worker())
        self.ledger.enqueue('b' * 64, 'later', 1, self.now, self.now, self.event)
        self.assertIsNone(self.ledger.claim(self.now))
        with self.ledger.connect() as db:
            self.assertEqual(db.execute("SELECT status FROM deliveries WHERE digest=?", ('a' * 64,)).fetchone()[0], 'uncertain')

    def test_modified_projection_never_writes(self):
        with self.ledger.connect() as db:
            db.execute("UPDATE pr_projection SET body=?", ('{}',))
        self.assertTrue(self.run_worker())
        self.assertEqual(self.api.writes, 0)

    def test_projection_insert_failure_does_not_acknowledge_delivery(self):
        with self.ledger.connect() as db:
            db.execute('DROP TABLE pr_projection')
        with self.assertRaises(sqlite3.Error):
            self.ledger.enqueue('b' * 64, 'later', 1, self.now, self.now, self.event)
        with self.ledger.connect() as db:
            self.assertIsNone(db.execute('SELECT digest FROM deliveries WHERE digest=?', ('b' * 64,)).fetchone())

    def test_http_persists_only_authenticated_projection(self):
        secret = b'1234567890abcdef' * 2
        event = fixture()
        event['pull_request']['updated_at'] = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        event['installation'] = {'id': 123}
        event['pull_request']['title'] = 'untrusted title'
        raw = json.dumps(event).encode()
        server = HTTPServer(('127.0.0.1', 0), worker.handler_for(self.ledger, secret, 123, capture_pr=True))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        signature = 'sha256=' + hmac.new(secret, raw, hashlib.sha256).hexdigest()
        def post(signature, delivery):
            conn = http.client.HTTPConnection('127.0.0.1', server.server_port)
            conn.request('POST', '/github', body=raw, headers={'X-Hub-Signature-256': signature,
                'X-GitHub-Event': 'pull_request', 'X-GitHub-Delivery': delivery})
            status = conn.getresponse().status
            conn.close()
            return status
        self.assertEqual(post('sha256=' + '0' * 64, 'bad'), 400)
        self.assertEqual(post(signature, 'good'), 202)
        projected = self.ledger.projection(hashlib.sha256(raw).hexdigest())
        self.assertNotIn('title', projected['pull_request'])
        self.assertEqual(projected['number'], 1)

    def test_signed_lifecycle_events_trigger_native_reads_not_initial_writes(self):
        with self.ledger.connect() as db:
            db.execute("UPDATE deliveries SET status='done'")
        secret = b'1234567890abcdef' * 2
        server = HTTPServer(('127.0.0.1', 0), worker.handler_for(self.ledger, secret, 123, capture_pr=True))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        for action, draft, decision, expected in (
            ('reopened', False, None, 'unknown'),
            ('synchronize', False, 'CHANGES_REQUESTED', 'observed'),
            ('converted_to_draft', True, 'APPROVED', 'draft'),
        ):
            with self.subTest(action=action):
                event = fixture()
                event['action'] = action
                event['installation'] = {'id': 123}
                event['pull_request']['updated_at'] = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
                raw = json.dumps(event).encode()
                signature = 'sha256=' + hmac.new(secret, raw, hashlib.sha256).hexdigest()
                conn = http.client.HTTPConnection('127.0.0.1', server.server_port)
                conn.request('POST', '/github', body=raw, headers={'X-Hub-Signature-256': signature,
                    'X-GitHub-Event': 'pull_request', 'X-GitHub-Delivery': 'native-' + action.replace('_', '-')})
                self.assertEqual(conn.getresponse().status, 202)
                conn.close()
                digest = hashlib.sha256(raw).hexdigest()
                snapshot = {'number': 1, 'state': 'OPEN', 'isDraft': draft, 'headRefOid': 'a' * 40,
                            'updatedAt': event['pull_request']['updated_at'], 'reviewDecision': decision}
                with patch.object(worker, 'REGISTRY', self.registry):
                    worker.process_one(self.ledger, self.pause, False, revision=lambda: 'b' * 40,
                                       process=lambda *args, **kwargs: [], token_provider=FakeToken(),
                                       native_observe=True, native_reader=lambda n: dict(snapshot))
                with self.ledger.connect() as db:
                    entries = [json.loads(row[0]) for row in db.execute(
                        'SELECT entry FROM journal WHERE digest=?', (digest,))]
                self.assertEqual(entries[0]['status'], expected)
                self.assertEqual(self.api.writes, 0)
