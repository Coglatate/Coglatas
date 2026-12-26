import json
import hashlib
import hmac
import http.client
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from http.server import HTTPServer
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts/label-classification'))
import test_apply_pr_classification as fixtures
import review_webhook_worker as worker
import pr_classification_event as bridge
from test_apply_pr_classification import FakeGitHub, registry, REPO, REPO_ID, HEAD, RULES

NOW = datetime(2026, 12, 25, 3, 0, tzinfo=timezone.utc)


def event():
    return {'action': 'opened', 'number': 17, 'repository': {'id': REPO_ID, 'full_name': REPO},
            'pull_request': {'number': 17, 'node_id': 'PR_node', 'state': 'open', 'draft': False,
                             'updated_at': '2026-12-25T03:00:00Z', 'head': {'sha': HEAD},
                             'base': {'repo': {'id': REPO_ID}}}}


class Token:
    def ensure(self):
        pass


class ClassificationWorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name).resolve()
        self.path = root / 'db.sqlite'
        worker.Ledger.initialize(self.path)
        self.ledger = worker.Ledger(self.path)
        self.pause = root / 'pause'
        self.registry, self.rules = root / 'registry.json', root / 'rules.json'
        self.registry.write_text(json.dumps(registry()), encoding='utf-8')
        self.rules.write_text(json.dumps(RULES), encoding='utf-8')
        self.ledger.enqueue('a' * 64, 'delivery', 17, NOW.timestamp(), NOW.timestamp(), event())
        self.api = FakeGitHub()

    def run_worker(self, token=True, gate=lambda: None):
        with patch.object(worker, 'REGISTRY', self.registry), patch.object(worker, 'RULES', self.rules):
            return worker.process_one(self.ledger, self.pause, False, revision=lambda: 'a' * 40,
                                      process=lambda *a, **k: [], now=NOW.timestamp(),
                                      token_provider=Token() if token else None, writer_gate=gate,
                                      classify_apply=True, classifier_api=self.api)

    def test_classifier_requires_writer_gate_before_and_after_intent(self):
        calls = 0
        def gate():
            nonlocal calls
            calls += 1
            # The classification guard is called before intent and again after
            # the durable record; deny only on the latter invocation.
            if calls >= 4:
                raise ValueError('external writer enabled')
        self.assertTrue(self.run_worker(gate=gate))
        self.assertGreaterEqual(calls, 4)
        self.assertEqual(self.api.writes, [])
        self.assertEqual(self.status(), 'uncertain')

    def test_guarded_projection_batch_needs_exact_scope_and_fresh_event_after_intent(self):
        api, policy, rules, target, _ = fixtures.multiple_classification_fixture('component')
        api.files.append({'filename': 'frontend/src/app.ts', 'status': 'modified'})
        api.pr['changed_files'] = len(api.files)
        api.labels = [{'name': 'manual'}]
        original = event()['pull_request']
        additions = (target, 'layer: frontend')
        event_current = True
        posts = []

        def event_evidence(_event, _now):
            if not event_current:
                raise ValueError('event expired')
            return original

        def admit(_entry):
            nonlocal event_current
            event_current = False
            return True

        api.add_many = lambda *args: posts.append(args)
        with self.assertRaisesRegex(ValueError, 'event expired'):
            bridge.reconcile_projection(
                api, policy, rules, event(), event_evidence=event_evidence, expected_main='a' * 40,
                revision_is_current=lambda _: True, paused=lambda: False, record_intent=admit, apply=True,
                batch={'additions': additions, 'permitted_labels': frozenset(additions), 'max_labels': 2})
        self.assertEqual(posts, [])

    def test_classifier_rejects_missing_writer_gate(self):
        with self.assertRaises(ValueError):
            self.run_worker(gate=None)
        self.assertEqual(self.api.writes, [])

    def status(self):
        with self.ledger.connect() as db:
            return db.execute('SELECT status FROM deliveries').fetchone()[0]

    def test_authenticated_projection_writes_one_supported_candidate(self):
        self.assertTrue(self.run_worker())
        self.assertEqual(self.api.writes, [(17, 'layer: frontend')])
        self.assertEqual(self.status(), 'done')
        with self.ledger.connect() as db:
            rows = [json.loads(x[0]) for x in db.execute('SELECT entry FROM journal ORDER BY id')]
        self.assertEqual(sum(x.get('event') == 'write-started' for x in rows), 1)
        self.assertEqual(rows[0]['deliverySha256'], 'a' * 64)

    def test_uncertain_write_fences_next_delivery(self):
        self.api.fail_write = True
        self.assertTrue(self.run_worker())
        self.assertEqual(self.status(), 'uncertain')
        self.ledger.enqueue('b' * 64, 'later', 17, NOW.timestamp(), NOW.timestamp(), event())
        self.assertIsNone(self.ledger.claim(NOW.timestamp()))

    def test_inactive_registry_and_manual_classification_do_not_write(self):
        reg = registry()
        reg['labels'][0]['lifecycle'] = 'proposed'
        self.registry.write_text(json.dumps(reg), encoding='utf-8')
        self.assertTrue(self.run_worker())
        self.assertEqual(self.api.writes, [])
        self.assertEqual(self.status(), 'done')

    def test_missing_token_or_changed_projection_never_writes(self):
        with self.assertRaises(ValueError):
            self.run_worker(token=False)
        with self.ledger.connect() as db:
            db.execute("UPDATE pr_projection SET body='{}'")
        self.assertTrue(self.run_worker())
        self.assertEqual(self.api.writes, [])
        self.assertEqual(self.status(), 'failed')

    def test_head_draft_pause_and_expired_event_fail_closed(self):
        for mutation in ('head', 'draft', 'pause', 'expired'):
            with self.subTest(mutation=mutation):
                api = FakeGitHub()
                if mutation == 'head':
                    api.pr['head']['sha'] = 'd' * 40
                if mutation == 'draft':
                    api.pr['draft'] = True
                with self.assertRaises(ValueError):
                    bridge.reconcile_projection(
                        api, registry(), RULES, event(), event_evidence=worker.pr_webhook_adapter.event_evidence,
                        expected_main='a' * 40, revision_is_current=lambda _: True,
                        paused=lambda: mutation == 'pause', record_intent=lambda _: None, apply=True,
                        now=NOW + timedelta(minutes=11) if mutation == 'expired' else NOW)
                self.assertEqual(api.writes, [])

    def test_intent_time_label_drift_stops_post(self):
        def drift(_):
            self.api.labels.append({'name': 'layer : backend'})
        with self.assertRaises(ValueError):
            bridge.reconcile_projection(
                self.api, registry(), RULES, event(), event_evidence=worker.pr_webhook_adapter.event_evidence,
                expected_main='a' * 40, revision_is_current=lambda _: True, paused=lambda: False,
                record_intent=drift, apply=True, now=NOW)
        self.assertEqual(self.api.writes, [])

    def test_draft_changes_between_outer_and_inner_snapshots(self):
        original = self.api.read
        count = 0
        def changed(endpoint):
            nonlocal count
            if endpoint == f'repos/{REPO}/pulls/17':
                count += 1
                if count == 3:
                    self.api.pr['draft'] = True
            return original(endpoint)
        self.api.read = changed
        with self.assertRaises(ValueError):
            bridge.reconcile_projection(
                self.api, registry(), RULES, event(), event_evidence=worker.pr_webhook_adapter.event_evidence,
                expected_main='a' * 40, revision_is_current=lambda _: True, paused=lambda: False,
                record_intent=lambda _: None, apply=True, now=NOW)
        self.assertEqual(self.api.writes, [])

    def test_signed_followup_events_classify_without_initial_review_write(self):
        for action in ('reopened', 'synchronize'):
            with self.subTest(action=action):
                path = self.path.with_name(action + '.sqlite')
                worker.Ledger.initialize(path)
                ledger = worker.Ledger(path)
                stamp = datetime.now(timezone.utc).replace(microsecond=0)
                payload = event()
                payload['action'] = action
                payload['pull_request']['updated_at'] = stamp.strftime('%Y-%m-%dT%H:%M:%SZ')
                payload['installation'] = {'id': 123}
                api = FakeGitHub()
                api.pr['updated_at'] = payload['pull_request']['updated_at']
                raw, secret = json.dumps(payload).encode(), b'secret-0123456789' * 2
                server = HTTPServer(('127.0.0.1', 0), worker.handler_for(
                    ledger, secret, 123, capture_pr=True, capture_classification=True))
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    signature = 'sha256=' + hmac.new(secret, raw, hashlib.sha256).hexdigest()
                    conn = http.client.HTTPConnection('127.0.0.1', server.server_port)
                    conn.request('POST', '/github', body=raw, headers={'X-Hub-Signature-256': signature,
                                 'X-GitHub-Event': 'pull_request', 'X-GitHub-Delivery': action})
                    self.assertEqual(conn.getresponse().status, 202)
                    conn.close()
                    with patch.object(worker, 'REGISTRY', self.registry), patch.object(worker, 'RULES', self.rules), \
                         patch.object(worker.pr_webhook_adapter, 'reconcile_pr_event', side_effect=AssertionError('initial review path invoked')):
                        self.assertTrue(worker.process_one(ledger, self.pause, False, revision=lambda: 'a' * 40,
                                        process=lambda *a, **k: [], now=time.time(), token_provider=Token(), writer_gate=lambda: None,
                                        pr_apply=True, classify_apply=True, classifier_api=api))
                    self.assertEqual(api.writes, [(17, 'layer: frontend')])
                finally:
                    server.shutdown()
                    server.server_close()
                    thread.join()

    def test_followup_projection_rejects_drift_and_initial_adapter(self):
        for action in ('reopened', 'synchronize'):
            e = event()
            e['action'] = action
            with self.subTest(action=action):
                with self.assertRaises(ValueError):
                    worker.pr_webhook_adapter.project_pr_event(e, now=NOW)
                projected = worker.pr_webhook_adapter.project_pr_event(e, now=NOW, classification=True)
                for drift in ('head', 'draft'):
                    api = FakeGitHub()
                    if drift == 'head':
                        api.pr['head']['sha'] = 'd' * 40
                    else:
                        api.pr['draft'] = True
                    with self.assertRaises(ValueError):
                        bridge.reconcile_projection(api, registry(), RULES, projected,
                            event_evidence=worker.pr_webhook_adapter.classification_event_evidence,
                            expected_main='a' * 40, revision_is_current=lambda _: True,
                            paused=lambda: False, record_intent=lambda _: None, apply=True, now=NOW)
                    self.assertEqual(api.writes, [])

    def test_followup_gate_denial_after_intent_fences_without_write(self):
        for action in ('reopened', 'synchronize'):
            with self.subTest(action=action):
                path = self.path.with_name(action + '-gate.sqlite')
                worker.Ledger.initialize(path)
                ledger = worker.Ledger(path)
                payload = event()
                payload['action'] = action
                ledger.enqueue('c' * 64, action + '-gate', 17, NOW.timestamp(), NOW.timestamp(), payload)
                api = FakeGitHub()
                calls = 0
                def gate():
                    nonlocal calls
                    calls += 1
                    if calls >= 4:
                        raise ValueError('external writer enabled')
                with patch.object(worker, 'REGISTRY', self.registry), patch.object(worker, 'RULES', self.rules):
                    self.assertTrue(worker.process_one(ledger, self.pause, False, revision=lambda: 'a' * 40,
                                    process=lambda *a, **k: [], now=NOW.timestamp(), token_provider=Token(),
                                    writer_gate=gate, classify_apply=True, classifier_api=api))
                self.assertEqual(api.writes, [])
                with ledger.connect() as db:
                    self.assertEqual(db.execute('SELECT status FROM deliveries').fetchone()[0], 'uncertain')

    def test_signed_http_delivery_drives_classifier(self):
        path = self.path.with_name('http.sqlite')
        worker.Ledger.initialize(path)
        ledger = worker.Ledger(path)
        stamp = datetime.now(timezone.utc).replace(microsecond=0)
        payload = event()
        payload['pull_request']['updated_at'] = stamp.strftime('%Y-%m-%dT%H:%M:%SZ')
        payload['installation'] = {'id': 123}
        self.api.pr['updated_at'] = payload['pull_request']['updated_at']
        raw, secret = json.dumps(payload).encode(), b'secret-0123456789' * 2
        server = HTTPServer(('127.0.0.1', 0), worker.handler_for(ledger, secret, 123, capture_pr=True))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        signature = 'sha256=' + hmac.new(secret, raw, hashlib.sha256).hexdigest()
        conn = http.client.HTTPConnection('127.0.0.1', server.server_port)
        conn.request('POST', '/github', body=raw, headers={'X-Hub-Signature-256': signature,
                     'X-GitHub-Event': 'pull_request', 'X-GitHub-Delivery': 'http-test'})
        self.assertEqual(conn.getresponse().status, 202)
        conn.close()
        with patch.object(worker, 'REGISTRY', self.registry), patch.object(worker, 'RULES', self.rules):
            self.assertTrue(worker.process_one(ledger, self.pause, False, revision=lambda: 'a' * 40,
                            process=lambda *a, **k: [], now=time.time(), token_provider=Token(), writer_gate=lambda: None,
                            classify_apply=True, classifier_api=self.api))
        self.assertEqual(self.api.writes, [(17, 'layer: frontend')])

    def test_authenticated_projection_can_add_a_second_supported_component(self):
        self.api, reg, rules, target, peer = fixtures.multiple_classification_fixture('component')
        self.registry.write_text(json.dumps(reg), encoding='utf-8')
        self.rules.write_text(json.dumps(rules), encoding='utf-8')
        self.assertTrue(self.run_worker())
        self.assertEqual(self.api.writes, [(17, target)])
        self.assertEqual({item['name'] for item in self.api.labels}, {'manual', target, peer})
        self.assertEqual(self.status(), 'done')
