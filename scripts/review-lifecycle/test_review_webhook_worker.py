import hashlib
import hmac
import http.client
import json
import sqlite3
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from http.server import HTTPServer
from unittest.mock import Mock, patch
from types import SimpleNamespace

import review_webhook_worker as worker
from test_thread_attention_canary import FakeGitHub as FakeThreadAPI, approved_registry
from test_request_attention_canary import FakeGitHub as FakeRequestAPI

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


class FakeToken:
    def ensure(self):
        pass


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

    def test_recent_signed_comment_timestamp_can_refresh_old_pr_signal(self):
        event = payload(action='created')
        event['pull_request']['updated_at'] = '2020-01-01T00:00:00Z'
        event['comment'] = {'updated_at': datetime.fromtimestamp(NOW, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}
        self.assertEqual(self.valid(event, 'pull_request_review_comment')[2], NOW)

    def test_dirty_or_stale_trusted_checkout_is_rejected(self):
        sha = 'a' * 40
        for dirty, remote in ((' M code.py\n', sha), ('', 'b' * 40)):
            outputs = [SimpleNamespace(stdout=sha), SimpleNamespace(stdout=dirty),
                       SimpleNamespace(stdout=json.dumps({'object': {'sha': remote}}))]
            with patch.object(worker.subprocess, 'run', side_effect=outputs), self.assertRaises(ValueError):
                worker.verify_revision()


class LedgerTests(unittest.TestCase):
    def test_durable_write_intent_allows_one_reservation_per_delivery_and_kind(self):
        self.enqueue()
        digest, _ = self.ledger.claim(NOW)
        both_ready = threading.Barrier(2, timeout=5)

        def reserve():
            another_connection = worker.Ledger(self.path)
            both_ready.wait()
            try:
                another_connection.record_intent(digest, 'initial-pr', {'event': 'write-started'})
            except ValueError as error:
                self.assertIn('already recorded', str(error))
                return False
            return True

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(lambda _: reserve(), range(2))), [False, True])
        reopened = worker.Ledger(self.path)
        reopened.record_intent(digest, 'threads', {'event': 'before-write'})
        with self.assertRaisesRegex(ValueError, 'already recorded'):
            reopened.record_intent(digest, 'initial-pr', {'event': 'write-started'})

    def test_standing_quota_is_shared_across_policy_epochs_and_connections(self):
        second = 'b' * 64
        self.enqueue()
        self.enqueue(digest=second, number=12, delivery='delivery-2')
        first, first_number = self.ledger.claim(NOW)
        second, second_number = self.ledger.claim(NOW)
        both_ready = threading.Barrier(2, timeout=5)

        def reserve(row):
            delivery, number, policy = row
            another_connection = worker.Ledger(self.path)
            both_ready.wait()
            try:
                return another_connection.record_standing_intent(
                    delivery, 'initial-pr', {'event': 'write-started'}, policy_sha256=policy,
                    number=number, starts=int(NOW) - 1, expires=int(NOW) + 3600,
                    limits={900: 1, 3600: 4, 86400: 12})
            except ValueError as error:
                self.assertIn('quota exhausted', str(error))
                return False

        with patch.object(worker.time, 'time', return_value=NOW), ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(reserve, [(first, first_number, 'c' * 64), (second, second_number, 'd' * 64)]))
        self.assertEqual(sorted(results), [False, True])
        with self.ledger.connect() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM journal').fetchone()[0], 1)

    def test_standing_quota_rejects_expired_policy_or_wrong_target(self):
        self.enqueue()
        digest, _ = self.ledger.claim(NOW)
        policy = {'policy_sha256': 'c' * 64, 'starts': int(NOW) - 1, 'expires': int(NOW),
                  'limits': {900: 1, 3600: 4, 86400: 12}}
        with patch.object(worker.time, 'time', return_value=NOW):
            with self.assertRaisesRegex(ValueError, 'expired'):
                self.ledger.record_standing_intent(digest, 'initial-pr', {}, number=11, **policy)
            with self.assertRaisesRegex(ValueError, 'does not match'):
                self.ledger.record_standing_intent(
                    digest, 'initial-pr', {}, number=12, **(policy | {'expires': int(NOW) + 1}))
        with self.ledger.connect() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM journal').fetchone()[0], 0)

    def test_claim_does_not_recreate_missing_ledger(self):
        self.enqueue()
        self.path.unlink()
        with self.assertRaises(sqlite3.OperationalError):
            self.ledger.claim(NOW)
        self.assertFalse(self.path.exists())

    def test_native_observation_uses_fresh_state_without_writes(self):
        for number, state, draft, decision, expected, proposed in (
            (11, 'OPEN', False, None, 'unknown', None),
            (12, 'OPEN', True, 'APPROVED', 'draft', 'review: deferred'),
            (13, 'OPEN', False, 'CHANGES_REQUESTED', 'observed', 'review: changes-requested'),
            (14, 'CLOSED', False, 'APPROVED', 'inactive', None),
        ):
            with self.subTest(number=number):
                digest = str(number) * 32
                self.enqueue(digest, number, 'native-' + str(number))
                snapshot = {'number': number, 'state': state, 'isDraft': draft,
                            'headRefOid': 'a' * 40, 'updatedAt': '2026-12-25T00:00:00Z',
                            'reviewDecision': decision}
                with patch.object(worker, 'REGISTRY', self.registry):
                    worker.process_one(self.ledger, self.pause, False, lambda: 'b' * 40,
                                       lambda *args, **kwargs: 0, NOW, FakeToken(),
                                       native_observe=True, native_reader=lambda n: dict(snapshot))
                self.assertEqual(self.status(digest), 'done')
                with self.ledger.connect() as db:
                    entries = [json.loads(row[0]) for row in db.execute(
                        'SELECT entry FROM journal WHERE digest=?', (digest,))]
                result = next(e for e in entries if e.get('event') == 'native-review-observation')
                self.assertEqual((result['status'], result['proposedLabel']), (expected, proposed))
                self.assertFalse(any(e.get('event') == 'before-write' for e in entries))

    def test_native_observation_rejects_changed_read_and_ambient_token(self):
        self.enqueue()
        snapshot = {'number': 11, 'state': 'OPEN', 'isDraft': False, 'headRefOid': 'a' * 40,
                    'updatedAt': '2026-12-25T00:00:00Z', 'reviewDecision': 'APPROVED'}
        changed = {**snapshot, 'headRefOid': 'b' * 40, 'reviewDecision': 'REVIEW_REQUIRED'}
        snapshots = iter([snapshot, changed])
        with self.assertRaises(ValueError):
            worker.process_one(self.ledger, self.pause, False, native_observe=True)
        with patch.object(worker, 'REGISTRY', self.registry):
            worker.process_one(self.ledger, self.pause, False, lambda: 'c' * 40,
                               lambda *args, **kwargs: 0, NOW, FakeToken(),
                               native_observe=True, native_reader=lambda n: next(snapshots))
        with self.ledger.connect() as db:
            entry = json.loads(db.execute('SELECT entry FROM journal').fetchone()[0])
        self.assertEqual((entry['status'], entry['proposedLabel']), ('unknown', None))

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

    def test_storage_limits_refuse_new_records_before_acknowledgement(self):
        self.enqueue()
        with patch.object(worker, 'MAX_DELIVERIES', 1), self.assertRaises(RuntimeError):
            self.enqueue('b' * 64, 12, 'delivery-2')
        with patch.object(worker, 'MAX_JOURNAL', 0), self.assertRaises(RuntimeError):
            self.ledger.record('a' * 64, {'event': 'before-write'})
        with self.ledger.connect() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM deliveries').fetchone()[0], 1)
            self.assertEqual(db.execute('SELECT count(*) FROM journal').fetchone()[0], 0)

    def test_journal_slots_are_reserved_for_all_accepted_deliveries(self):
        with patch.object(worker, 'MAX_JOURNAL', worker.JOURNAL_RESERVE_PER_DELIVERY):
            self.enqueue()
            with self.assertRaises(RuntimeError):
                self.enqueue('b' * 64, 12, 'delivery-2')
            with patch.object(worker, 'REGISTRY', self.registry):
                self.assertTrue(worker.process_one(self.ledger, self.pause, False, lambda: 'a' * 40,
                                                    lambda *args, **kwargs: 0, NOW))
            self.assertEqual(self.status(), 'done')

    def test_low_disk_rejects_enqueue_and_intent(self):
        with patch.object(worker.shutil, 'disk_usage', return_value=SimpleNamespace(free=0)):
            with self.assertRaises(RuntimeError):
                self.enqueue()
            with self.assertRaises(RuntimeError):
                self.ledger.record('a' * 64, {'event': 'before-write'})

    def test_write_mode_requires_jwt_even_with_ambient_cli_credentials(self):
        args = ['worker', '--ledger', str(self.path), '--pause-file', str(self.pause)]
        env = {'REVIEW_WEBHOOK_APPLY': 'true', 'REVIEW_WEBHOOK_SECRET': 'x' * 32,
               'REVIEW_WEBHOOK_INSTALLATION_ID': str(INSTALLATION)}
        with patch.object(sys, 'argv', args), patch.dict(worker.os.environ, env, clear=True), \
             patch.object(worker, 'serve') as serve:
            with self.assertRaises(ValueError):
                worker.main()
            serve.assert_not_called()

    def test_scheduler_requires_jwt_before_startup_gate_even_with_ambient_credentials(self):
        args = ['worker', '--ledger', str(self.path), '--pause-file', str(self.pause)]
        env = {'REVIEW_WEBHOOK_SCHEDULE_ENABLED': 'true', 'REVIEW_WEBHOOK_SECRET': 'x' * 32,
               'REVIEW_WEBHOOK_INSTALLATION_ID': str(INSTALLATION),
               'REVIEW_EXTERNAL_WRITERS_DISABLED': 'true', 'GH_TOKEN': 'ambient'}
        with patch.object(sys, 'argv', args), patch.dict(worker.os.environ, env, clear=True), \
             patch.object(worker, 'external_writer_gate') as gate, patch.object(worker, 'serve') as serve:
            with self.assertRaisesRegex(ValueError, 'explicit App JWT file required'):
                worker.main()
            gate.assert_not_called()
            serve.assert_not_called()

    def test_direct_scheduler_rejects_missing_provider_with_injected_api(self):
        with self.assertRaisesRegex(ValueError, 'installation-token provider required for scheduling'):
            worker.serve(self.ledger, SECRET, INSTALLATION, self.pause, False, 8080,
                         schedule=True, writer_gate=Mock(), scheduler_api=Mock())
        self.assertFalse(Path(str(self.path) + '.worker-lock').exists())

    def test_apply_without_explicit_provider_never_claims(self):
        self.enqueue()
        with self.assertRaises(ValueError):
            worker.process_one(self.ledger, self.pause, True, now=NOW)
        self.assertEqual(self.status(), 'pending')

    def test_main_selects_token_scope_and_verifies_before_startup_gate(self):
        args = ['worker', '--ledger', str(self.path), '--pause-file', str(self.pause)]
        env = {'REVIEW_WEBHOOK_SECRET': 'x' * 32, 'REVIEW_WEBHOOK_INSTALLATION_ID': str(INSTALLATION),
               'REVIEW_APP_JWT_FILE': str(self.root / 'jwt'),
               'REVIEW_EXTERNAL_WRITERS_DISABLED': 'true'}
        observe = 'NATIVE_REVIEW_WEBHOOK_OBSERVE'
        schedule = 'REVIEW_WEBHOOK_SCHEDULE_ENABLED'
        apply = 'REVIEW_WEBHOOK_APPLY'
        pr_apply = 'INITIAL_PR_WEBHOOK_APPLY'
        classify = 'PR_CLASSIFICATION_WEBHOOK_APPLY'
        for modes, observe_only, scheduled_read_only in (
                ((observe,), True, False),
                ((schedule,), False, True),
                ((observe, schedule), False, True),
                ((observe, apply), False, False),
                ((observe, pr_apply), False, False),
                ((schedule, apply), False, False),
                ((schedule, pr_apply), False, False),
                ((classify,), False, False),
                ((observe, classify), False, False),
                ((schedule, classify), False, False),
                ((observe, schedule, classify), False, False)):
            with self.subTest(modes=modes), patch.object(sys, 'argv', args), \
                 patch.dict(worker.os.environ, {**env, **dict.fromkeys(modes, 'true')}, clear=True), \
                 patch.object(worker, 'InstallationToken') as token, \
                 patch.object(worker, 'external_writer_gate', new_callable=Mock) as gate, \
                 patch.object(worker, 'Ledger'), \
                 patch.object(worker, 'serve') as serve:
                calls = Mock()
                calls.attach_mock(token.return_value.ensure, 'ensure')
                calls.attach_mock(gate, 'gate')
                calls.attach_mock(serve, 'serve')
                worker.main()
                token.assert_called_once_with(env['REVIEW_APP_JWT_FILE'], INSTALLATION,
                                              observation_only=observe_only,
                                              scheduled_read_only=scheduled_read_only)
                self.assertEqual([call[0] for call in calls.mock_calls],
                                 ['ensure', 'serve'] if observe_only else
                                 ['ensure', 'gate', 'serve'])
                if pr_apply in modes:
                    gate.assert_called_once_with(include_initial_pr=True)

    def test_scheduler_mint_failure_stops_before_startup_gate(self):
        args = ['worker', '--ledger', str(self.path), '--pause-file', str(self.pause)]
        env = {'REVIEW_WEBHOOK_SCHEDULE_ENABLED': 'true', 'REVIEW_WEBHOOK_SECRET': 'x' * 32,
               'REVIEW_WEBHOOK_INSTALLATION_ID': str(INSTALLATION),
               'REVIEW_APP_JWT_FILE': str(self.root / 'jwt'),
               'REVIEW_EXTERNAL_WRITERS_DISABLED': 'true'}
        with patch.object(sys, 'argv', args), patch.dict(worker.os.environ, env, clear=True), \
             patch.object(worker, 'InstallationToken') as token, \
             patch.object(worker, 'external_writer_gate') as gate, patch.object(worker, 'serve') as serve:
            token.return_value.ensure.side_effect = ValueError('installation token permission scope mismatch')
            with self.assertRaisesRegex(ValueError, 'permission scope mismatch'):
                worker.main()
            gate.assert_not_called()
            serve.assert_not_called()

    def test_installation_token_is_minted_with_fixed_id_scope_and_verified(self):
        jwt_file = self.root / 'jwt'
        jwt_file.write_text('header.payload.signature', encoding='utf-8')
        expiration = datetime.fromtimestamp(NOW + 3600, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        issued = {'token': 'ghs_explicit', 'expires_at': expiration,
                  'permissions': {**worker.InstallationToken.PERMISSIONS, 'metadata': 'read'}}
        repositories = {'total_count': 1, 'repositories': [{'id': worker.REPO_ID, 'full_name': worker.REPO}]}
        calls = []
        def run(args, **kwargs):
            calls.append((args, kwargs))
            return SimpleNamespace(stdout=json.dumps(issued if len(calls) == 1 else repositories))
        provider = worker.InstallationToken(jwt_file, INSTALLATION, run)
        with patch.dict(worker.os.environ, {'GH_TOKEN': 'ambient'}, clear=False):
            provider.ensure(NOW)
            self.assertEqual(worker.os.environ['GH_TOKEN'], 'ghs_explicit')
        self.assertIn(f'app/installations/{INSTALLATION}/access_tokens', calls[0][0])
        self.assertEqual(json.loads(calls[0][1]['input'])['repository_ids'], [worker.REPO_ID])
        self.assertEqual(calls[0][1]['env']['GH_TOKEN'], 'header.payload.signature')
        self.assertEqual(calls[1][1]['env']['GH_TOKEN'], 'ghs_explicit')

    def test_observation_token_requires_exact_read_permissions(self):
        jwt_file = self.root / 'jwt'
        jwt_file.write_text('header.payload.signature', encoding='utf-8')
        expiration = datetime.fromtimestamp(NOW + 3600, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        requested = {'contents': 'read', 'pull_requests': 'read'}
        allowed = {**requested, 'metadata': 'read'}
        repositories = {'total_count': 1, 'repositories': [{'id': worker.REPO_ID, 'full_name': worker.REPO}]}
        for granted in (allowed, {**allowed, 'issues': 'write'}, {**allowed, 'pull_requests': 'write'},
                        {**allowed, 'actions': 'read'}, {'contents': 'read'}):
            with self.subTest(granted=granted), patch.dict(worker.os.environ, {'GH_TOKEN': 'ambient'}):
                issued = {'token': 'ghs_explicit', 'expires_at': expiration, 'permissions': granted}
                run = Mock(side_effect=[SimpleNamespace(stdout=json.dumps(value))
                                        for value in (issued, repositories)])
                provider = worker.InstallationToken(jwt_file, INSTALLATION, run, observation_only=True)
                if granted == allowed:
                    provider.ensure(NOW)
                    self.assertEqual(worker.os.environ['GH_TOKEN'], 'ghs_explicit')
                    self.assertEqual(run.call_count, 2)
                else:
                    with self.assertRaisesRegex(ValueError, 'permission scope mismatch'):
                        provider.ensure(NOW)
                    self.assertEqual(worker.os.environ['GH_TOKEN'], 'ambient')
                    self.assertEqual(run.call_count, 1)
                payload = json.loads(run.call_args_list[0].kwargs['input'])
                self.assertEqual(payload, {'repository_ids': [worker.REPO_ID], 'permissions': requested})

    def test_scheduler_token_requires_exact_read_permissions(self):
        jwt_file = self.root / 'jwt'
        jwt_file.write_text('header.payload.signature', encoding='utf-8')
        expiration = datetime.fromtimestamp(NOW + 3600, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        requested = {'contents': 'read', 'pull_requests': 'read', 'actions': 'read', 'variables': 'read'}
        allowed = {**requested, 'metadata': 'read'}
        repositories = {'total_count': 1, 'repositories': [{'id': worker.REPO_ID, 'full_name': worker.REPO}]}
        for granted in (allowed, {**allowed, 'issues': 'write'}, {**allowed, 'actions': 'write'},
                        {**allowed, 'variables': 'write'}, {**allowed, 'variables': None}):
            with self.subTest(granted=granted), patch.dict(worker.os.environ, {'GH_TOKEN': 'ambient'}):
                issued = {'token': 'ghs_explicit', 'expires_at': expiration, 'permissions': granted}
                run = Mock(side_effect=[SimpleNamespace(stdout=json.dumps(value))
                                        for value in (issued, repositories)])
                provider = worker.InstallationToken(jwt_file, INSTALLATION, run, scheduled_read_only=True)
                if granted == allowed:
                    provider.ensure(NOW)
                    self.assertEqual(worker.os.environ['GH_TOKEN'], 'ghs_explicit')
                    self.assertEqual(run.call_count, 2)
                else:
                    with self.assertRaisesRegex(ValueError, 'permission scope mismatch'):
                        provider.ensure(NOW)
                    self.assertEqual(worker.os.environ['GH_TOKEN'], 'ambient')
                    self.assertEqual(run.call_count, 1)
                payload = json.loads(run.call_args_list[0].kwargs['input'])
                self.assertEqual(payload, {'repository_ids': [worker.REPO_ID], 'permissions': requested})

    def test_token_mint_rejects_excess_permissions_or_wrong_repository(self):
        jwt_file = self.root / 'jwt'
        jwt_file.write_text('header.payload.signature', encoding='utf-8')
        expiration = datetime.fromtimestamp(NOW + 3600, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        for extra, repositories in (({'administration': 'write'}, {'total_count': 1, 'repositories': []}),
                                    ({}, {'total_count': 1, 'repositories': [{'id': 1, 'full_name': worker.REPO}]})):
            issued = {'token': 'ghs_explicit', 'expires_at': expiration,
                      'permissions': {**worker.InstallationToken.PERMISSIONS, **extra}}
            responses = iter([issued, repositories])
            provider = worker.InstallationToken(jwt_file, INSTALLATION,
                        lambda *args, **kwargs: SimpleNamespace(stdout=json.dumps(next(responses))))
            with self.assertRaises(ValueError):
                provider.ensure(NOW)

    def test_post_intent_native_drift_cancels_without_post(self):
        for drift in ('threads', 'labels', 'pause', 'revision'):
            with self.subTest(drift=drift):
                digest = hashlib.sha256(drift.encode()).hexdigest()
                self.enqueue(digest, 11, 'delivery-' + drift)
                registry = approved_registry()
                self.registry.write_text(json.dumps(registry), encoding='utf-8')
                api = FakeThreadAPI()
                requests_api = FakeRequestAPI()
                requests_api.nodes = []
                revisions = ['a' * 40]
                real_record = self.ledger.record
                def record(event_digest, entry):
                    real_record(event_digest, entry)
                    if entry.get('event') == 'before-write':
                        if drift == 'threads':
                            api.nodes[0]['isResolved'] = True
                        elif drift == 'labels':
                            api.current.append({'name': 'human-label'})
                        elif drift == 'pause':
                            self.pause.touch()
                        else:
                            revisions[0] = 'b' * 40
                with patch.object(worker, 'REGISTRY', self.registry), patch.object(self.ledger, 'record', side_effect=record):
                    worker.process_one(self.ledger, self.pause, True, lambda: revisions[0], now=NOW,
                                       token_provider=FakeToken(), thread_api=api, request_api=requests_api, writer_gate=lambda: None)
                self.assertEqual(api.writes, 0)
                with self.ledger.connect() as db:
                    rows = [json.loads(row[0]) for row in db.execute('SELECT entry FROM journal WHERE digest=?', (digest,))]
                intent = next(row for row in rows if row.get('event') == 'before-write')
                self.assertRegex(intent['evidenceSha256'], r'^[0-9a-f]{64}$')
                self.assertTrue(any(row.get('event') == 'write-cancelled-before-post' for row in rows))
                self.pause.unlink(missing_ok=True)
                self.assertEqual(self.status(digest), 'failed')
        followup = 'f' * 64
        self.enqueue(followup, 11, 'followup')
        self.assertEqual(self.ledger.claim(NOW), (followup, 11))

    def test_complete_evidence_and_durable_intent_allow_guarded_addition(self):
        self.enqueue()
        registry = approved_registry()
        self.registry.write_text(json.dumps(registry), encoding='utf-8')
        api, requests_api = FakeThreadAPI(), FakeRequestAPI()
        requests_api.nodes = []
        with patch.object(worker, 'REGISTRY', self.registry):
            worker.process_one(self.ledger, self.pause, True, lambda: 'a' * 40, now=NOW,
                               token_provider=FakeToken(), thread_api=api, request_api=requests_api, writer_gate=lambda: None)
        self.assertEqual(api.writes, 1)
        self.assertEqual(self.status(), 'done')
        with self.ledger.connect() as db:
            rows = [json.loads(row[0]) for row in db.execute('SELECT entry FROM journal')]
        self.assertTrue(any(row.get('event') == 'before-write' and row.get('evidenceSha256') for row in rows))

    def test_repeated_guarded_call_cannot_post_or_clear_first_attempt(self):
        self.enqueue()
        registry = approved_registry()
        self.registry.write_text(json.dumps(registry), encoding='utf-8')
        raw = FakeThreadAPI()

        def process(number, registry, apply, emit, *, thread_api, request_api):
            thread_api.threads(number, None)
            emit({'event': 'before-write', 'kind': 'threads', 'number': number,
                  'nodeId': thread_api.initial['id'], 'head': thread_api.initial['head'],
                  'beforeLabels': thread_api.initial_labels,
                  'unresolvedThreads': sum(not resolved for _, resolved in thread_api.initial['threads']),
                  'intendedAdditions': [worker.review_batch_item.threads.LABEL]})
            thread_api.add(number)
            thread_api.add(number)

        with patch.object(worker, 'REGISTRY', self.registry):
            worker.process_one(self.ledger, self.pause, True, lambda: 'a' * 40, process, NOW,
                               FakeToken(), thread_api=raw, writer_gate=lambda: None)
        self.assertEqual(raw.writes, 1)
        self.assertEqual(self.status(), 'uncertain')
        self.enqueue('b' * 64, 11, 'followup')
        self.assertIsNone(self.ledger.claim(NOW))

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
        def process(number, registry, apply, emit, **apis):
            emit({'event': 'before-write', 'kind': 'threads', 'number': number, 'add': ['example']})
            with self.ledger.connect() as db:
                self.assertEqual(db.execute('SELECT count(*) FROM journal').fetchone()[0], 1)
            emit({'event': 'after-write', 'number': number})
            return 0
        with patch.object(worker, 'REGISTRY', self.registry), patch.object(worker.GuardedAPI, 'prepare_intent', return_value='a' * 64):
            self.assertTrue(worker.process_one(self.ledger, self.pause, True, lambda: 'a' * 40, process, NOW, FakeToken(), writer_gate=lambda: None))
        self.assertEqual(self.status(), 'done')

    def test_sink_failure_prevents_write_and_uncertain_outcomes_block_followups(self):
        self.enqueue()
        writes = []
        def process(number, registry, apply, emit, **apis):
            emit({'event': 'before-write', 'kind': 'threads', 'number': number})
            writes.append(number)
            raise RuntimeError('unknown write outcome')
        with patch.object(worker, 'REGISTRY', self.registry), patch.object(self.ledger, 'record', side_effect=sqlite3.OperationalError), \
             patch.object(worker.GuardedAPI, 'prepare_intent', return_value='a' * 64):
            with self.assertRaises(sqlite3.OperationalError):
                worker.process_one(self.ledger, self.pause, True, lambda: 'a' * 40, process, NOW, FakeToken(), writer_gate=lambda: None)
        self.assertEqual(writes, [])
        self.assertEqual(self.status(), 'running')  # A failed journal cannot safely finalize the claim.
        self.ledger.interrupt_running()
        self.enqueue('b' * 64, 12, 'delivery-2')
        with patch.object(worker, 'REGISTRY', self.registry), patch.object(worker.GuardedAPI, 'prepare_intent', return_value='a' * 64):
            worker.process_one(self.ledger, self.pause, True, lambda: 'a' * 40, process, NOW, FakeToken(), writer_gate=lambda: None)
        self.assertEqual(self.status('b' * 64), 'uncertain')
        self.enqueue('c' * 64, 12, 'delivery-3')
        self.assertIsNone(self.ledger.claim(NOW))

    def test_pause_and_revision_change_stop_before_write(self):
        self.enqueue()
        self.pause.touch()
        with patch.object(worker, 'REGISTRY', self.registry):
            self.assertFalse(worker.process_one(self.ledger, self.pause, True, lambda: 'a' * 40,
                                                lambda *args, **kwargs: self.fail('called'), NOW, FakeToken(), writer_gate=lambda: None))
        self.assertEqual(self.status(), 'pending')
        self.pause.unlink()
        with patch.object(worker, 'REGISTRY', self.registry):
            worker.process_one(self.ledger, self.pause, False, lambda *args: 'a' * 40, lambda *args, **kwargs: 0, NOW)
        self.assertEqual(self.status(), 'done')
        self.enqueue('b' * 64, 12, 'delivery-2')
        revisions = iter(['a' * 40, 'b' * 40])
        def process(number, registry, apply, emit, **apis):
            emit({'event': 'before-write', 'kind': 'threads', 'number': number})
            self.fail('write must not be reached')
        with patch.object(worker, 'REGISTRY', self.registry):
            worker.process_one(self.ledger, self.pause, True, lambda: next(revisions), process, NOW, FakeToken(), writer_gate=lambda: None)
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

    def test_http_returns_503_without_acknowledging_when_full(self):
        server = HTTPServer(('127.0.0.1', 0), worker.handler_for(self.ledger, SECRET, INSTALLATION))
        self.addCleanup(server.server_close)
        event = payload()
        event['pull_request']['updated_at'] = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        body = json.dumps(event).encode()
        headers = {'X-Hub-Signature-256': sign(body), 'X-GitHub-Event': 'pull_request',
                   'X-GitHub-Delivery': 'delivery-full'}
        with patch.object(worker, 'MAX_DELIVERIES', 0):
            thread = threading.Thread(target=server.handle_request)
            thread.start()
            client = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=5)
            client.request('POST', '/github', body, headers)
            self.assertEqual(client.getresponse().status, 503)
            client.close()
            thread.join(timeout=5)
        with self.ledger.connect() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM deliveries').fetchone()[0], 0)

    def test_http_rejects_when_journal_has_no_reservation_then_recovers(self):
        server = HTTPServer(('127.0.0.1', 0), worker.handler_for(self.ledger, SECRET, INSTALLATION))
        self.addCleanup(server.server_close)
        event = payload()
        event['pull_request']['updated_at'] = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        body = json.dumps(event).encode()
        headers = {'X-Hub-Signature-256': sign(body), 'X-GitHub-Event': 'pull_request',
                   'X-GitHub-Delivery': 'delivery-journal-full'}
        for limit, expected in ((worker.JOURNAL_RESERVE_PER_DELIVERY - 1, 503),
                                (worker.JOURNAL_RESERVE_PER_DELIVERY, 202)):
            with patch.object(worker, 'MAX_JOURNAL', limit):
                thread = threading.Thread(target=server.handle_request)
                thread.start()
                client = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=5)
                client.request('POST', '/github', body, headers)
                self.assertEqual(client.getresponse().status, expected)
                client.close()
                thread.join(timeout=5)
        with patch.object(worker, 'REGISTRY', self.registry):
            self.assertTrue(worker.process_one(self.ledger, self.pause, False, lambda: 'a' * 40,
                                                lambda *args, **kwargs: 0))
        with self.ledger.connect() as db:
            self.assertEqual(db.execute('SELECT status FROM deliveries').fetchone()[0], 'done')


if __name__ == '__main__':
    unittest.main()
