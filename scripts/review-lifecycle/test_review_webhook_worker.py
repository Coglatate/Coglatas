import hashlib
import hmac
import http.client
import json
import sqlite3
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from pathlib import Path
from http.server import HTTPServer
from unittest.mock import patch
from types import SimpleNamespace

import review_webhook_worker as worker

SECRET = b'0123456789abcdef' * 2
INSTALLATION = 123
NOW = 1800000000.0


def payload(number=11, action='opened'):
    return {'action': action, 'number': number,
            'repository': {'id': worker.REPO_ID, 'full_name': worker.REPO},
            'installation': {'id': INSTALLATION}, 'pull_request': {'number': number,
                'updated_at': datetime.fromtimestamp(NOW, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}}


def sign(body):
    return 'sha256=' + hmac.new(SECRET, body, hashlib.sha256).hexdigest()


class DeliveryTests(unittest.TestCase):
    def valid(self, value=None, event='pull_request'):
        body = json.dumps(value or payload()).encode()
        return worker.validate_delivery(body, sign(body), event, INSTALLATION, SECRET, NOW)

    def test_valid_signature_repository_and_pr(self):
        number, digest, signed_at = self.valid()
        self.assertEqual(number, 11)
        self.assertEqual(len(digest), 64)
        self.assertEqual(signed_at, NOW)

    def test_tampering_unsupported_actions_and_identity_fail_closed(self):
        body = json.dumps(payload()).encode()
        for args in ((body + b' ', sign(body), 'pull_request', INSTALLATION, SECRET),
                     (body, 'sha256=' + '0' * 64, 'pull_request', INSTALLATION, SECRET),
                     (body, sign(body), 'issue_comment', INSTALLATION, SECRET),
                     (body, sign(body), 'pull_request', INSTALLATION + 1, SECRET)):
            with self.assertRaises(ValueError):
                worker.validate_delivery(*args)
        for key, value in (('action', 'labeled'), ('number', 12), ('repository', {'id': 1, 'full_name': worker.REPO}),
                           ('installation', {'id': True})):
            changed = payload()
            changed[key] = value
            with self.assertRaises(ValueError):
                self.valid(changed)

    def test_duplicate_keys_and_oversized_bodies_are_rejected(self):
        body = b'{"action":"opened","action":"closed"}'
        with self.assertRaises(ValueError):
            worker.validate_delivery(body, sign(body), 'pull_request', INSTALLATION, SECRET)
        huge = b' ' * (worker.MAX_BODY + 1)
        with self.assertRaises(ValueError):
            worker.validate_delivery(huge, sign(huge), 'pull_request', INSTALLATION, SECRET)

    def test_review_thread_events_are_only_wakeups(self):
        event = payload(action='resolved')
        self.assertEqual(self.valid(event, 'pull_request_review_thread')[0], 11)

    def test_stale_or_future_signed_pr_timestamp_fails_closed(self):
        body = json.dumps(payload()).encode()
        for now in (NOW - 1, NOW + worker.MAX_AGE_SECONDS + 1):
            with self.assertRaises(ValueError):
                worker.validate_delivery(body, sign(body), 'pull_request', INSTALLATION, SECRET, now)

    def test_dirty_or_stale_trusted_checkout_is_rejected(self):
        sha = 'a' * 40
        for dirty, remote in ((' M code.py\n', sha), ('', 'b' * 40)):
            outputs = [SimpleNamespace(stdout=sha), SimpleNamespace(stdout=dirty),
                       SimpleNamespace(stdout=json.dumps({'object': {'sha': remote}}))]
            with patch.object(worker.subprocess, 'run', side_effect=outputs), self.assertRaises(ValueError):
                worker.verify_revision()


class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.path = self.root / 'ledger.sqlite'
        worker.Ledger.initialize(self.path)
        self.ledger = worker.Ledger(self.path)
        self.pause = self.root / 'pause'
        self.registry = self.root / 'registry.json'
        self.registry.write_text('{"status":"active"}', encoding='utf-8')

    def enqueue(self, digest='a' * 64, number=11, delivery='delivery-1', now=NOW):
        return self.ledger.enqueue(digest, delivery, number, now, now)

    def status(self, digest='a' * 64):
        with self.ledger.connect() as db:
            return db.execute('SELECT status FROM deliveries WHERE digest=?', (digest,)).fetchone()[0]

    def test_replay_dedupes_signed_body_even_with_changed_delivery_header(self):
        self.assertTrue(self.enqueue())
        self.assertFalse(self.enqueue(delivery='other-delivery'))
        with self.assertRaises(ValueError):
            self.enqueue(digest='b' * 64)

    def test_stale_and_uncertain_block_only_the_affected_pr(self):
        self.enqueue(now=NOW - worker.MAX_AGE_SECONDS - 1)
        self.enqueue('b' * 64, 12, 'delivery-2')
        self.assertEqual(self.ledger.claim(NOW), ('b' * 64, 12))
        self.assertEqual(self.status(), 'expired')
        self.ledger.interrupt_running()
        self.enqueue('c' * 64, 12, 'delivery-3')
        self.enqueue('d' * 64, 13, 'delivery-4')
        self.assertEqual(self.ledger.claim(NOW), ('d' * 64, 13))
        self.assertEqual(self.status('b' * 64), 'uncertain')

    def test_intent_is_durable_before_adapter_write(self):
        self.enqueue()
        def process(number, registry, apply, emit):
            emit({'event': 'before-write', 'number': number, 'add': ['example']})
            with self.ledger.connect() as db:
                self.assertEqual(db.execute('SELECT count(*) FROM journal').fetchone()[0], 1)
            emit({'event': 'after-write', 'number': number})
            return 0
        with patch.object(worker, 'REGISTRY', self.registry):
            self.assertTrue(worker.process_one(self.ledger, self.pause, True, lambda: 'a' * 40, process, NOW))
        self.assertEqual(self.status(), 'done')

    def test_sink_failure_prevents_write_and_uncertain_outcomes_block_followups(self):
        self.enqueue()
        writes = []
        def process(number, registry, apply, emit):
            emit({'event': 'before-write', 'number': number})
            writes.append(number)
            raise RuntimeError('unknown write outcome')
        with patch.object(worker, 'REGISTRY', self.registry), patch.object(self.ledger, 'record', side_effect=sqlite3.OperationalError):
            with self.assertRaises(sqlite3.OperationalError):
                worker.process_one(self.ledger, self.pause, True, lambda: 'a' * 40, process, NOW)
        self.assertEqual(writes, [])
        self.assertEqual(self.status(), 'running')  # A failed journal cannot safely finalize the claim.
        self.ledger.interrupt_running()
        self.enqueue('b' * 64, 12, 'delivery-2')
        with patch.object(worker, 'REGISTRY', self.registry):
            worker.process_one(self.ledger, self.pause, True, lambda: 'a' * 40, process, NOW)
        self.assertEqual(self.status('b' * 64), 'uncertain')
        self.enqueue('c' * 64, 12, 'delivery-3')
        self.assertIsNone(self.ledger.claim(NOW))

    def test_pause_and_revision_change_stop_before_write(self):
        self.enqueue()
        self.pause.touch()
        with patch.object(worker, 'REGISTRY', self.registry):
            self.assertFalse(worker.process_one(self.ledger, self.pause, True, lambda: 'a' * 40,
                                                lambda *args: self.fail('called'), NOW))
        self.assertEqual(self.status(), 'pending')
        self.pause.unlink()
        with patch.object(worker, 'REGISTRY', self.registry):
            worker.process_one(self.ledger, self.pause, False, lambda: 'a' * 40, lambda *args: 0, NOW)
        self.assertEqual(self.status(), 'done')
        self.enqueue('b' * 64, 12, 'delivery-2')
        revisions = iter(['a' * 40, 'b' * 40])
        def process(number, registry, apply, emit):
            emit({'event': 'before-write', 'number': number})
            self.fail('write must not be reached')
        with patch.object(worker, 'REGISTRY', self.registry):
            worker.process_one(self.ledger, self.pause, True, lambda: next(revisions), process, NOW)
        self.assertEqual(self.status('b' * 64), 'failed')

    def test_concurrent_consumers_cannot_claim_same_pr(self):
        self.enqueue()
        self.enqueue('b' * 64, 11, 'delivery-2')
        results = []
        threads = [threading.Thread(target=lambda: results.append(self.ledger.claim(NOW))) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sum(item is not None for item in results), 1)

    def test_http_delivery_authenticates_raw_body_and_queues_once(self):
        server = HTTPServer(('127.0.0.1', 0), worker.handler_for(self.ledger, SECRET, INSTALLATION))
        self.addCleanup(server.server_close)
        event = payload()
        event['pull_request']['updated_at'] = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        body = json.dumps(event).encode()
        headers = {'X-Hub-Signature-256': sign(body), 'X-GitHub-Event': 'pull_request',
                   'X-GitHub-Delivery': 'delivery-http', 'Content-Type': 'application/json'}
        for expected, value in ((202, body), (202, body), (400, body + b' ')):
            thread = threading.Thread(target=server.handle_request)
            thread.start()
            client = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=5)
            client.request('POST', '/github', value, headers)
            self.assertEqual(client.getresponse().status, expected)
            client.close()
            thread.join(timeout=5)
            self.assertFalse(thread.is_alive())
        with self.ledger.connect() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM deliveries').fetchone()[0], 1)


if __name__ == '__main__':
    unittest.main()
