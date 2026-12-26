import base64
import json
import unittest
from unittest.mock import Mock

import initial_pr_canary_admission as admission
from lifecycle_additive_ledger import digest


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        self.main = 'a' * 40
        self.register = 'c' * 40
        self.intent = {'status': 'planned', 'repositoryId': admission.REPOSITORY_ID, 'number': 42,
                       'headSha': 'b' * 40, 'mainSha': self.main}
        self.intent['planSha256'] = digest(self.intent)
        self.reservation = {key: self.intent[key] for key in ('repositoryId', 'number', 'headSha',
                                                               'mainSha', 'planSha256')}
        self.reservation.update({'runId': 123, 'attempt': 1, 'state': 'consumed'})
        self.entries = [self.reservation]
        self.refs = iter([self.register, self.register])

    def api(self, args):
        path, = args
        if path == f'repos/{admission.REPOSITORY}':
            return {'id': admission.REPOSITORY_ID, 'full_name': admission.REPOSITORY}
        if path == f'repos/{admission.REPOSITORY}/git/ref/heads/initial-pr-canary-pr-write-authorization':
            return {'ref': admission.REGISTER_REF, 'object': {'type': 'commit', 'sha': next(self.refs)}}
        if path == f'repos/{admission.REPOSITORY}/contents/{admission.REGISTER_PATH}?ref={self.register}':
            raw = json.dumps({'schemaVersion': 1, 'reservations': self.entries}).encode()
            return {'path': admission.REGISTER_PATH, 'type': 'file', 'encoding': 'base64',
                    'size': len(raw), 'content': base64.b64encode(raw).decode()}
        raise AssertionError(path)

    def verify(self, **changes):
        options = {'register_sha': self.register, 'run_id': 123, 'attempt': 1, 'main_sha': self.main,
                   'event_name': 'workflow_dispatch', 'ref': 'refs/heads/main'}
        admission.verify(self.api, self.intent, **{**options, **changes})

    def test_matches_exact_consumed_record(self):
        self.verify()

    def test_never_reads_the_original_reservation_branch(self):
        api = Mock(wraps=self.api)
        admission.verify(api, self.intent, register_sha=self.register, run_id=123,
                         attempt=1, main_sha=self.main, event_name='workflow_dispatch',
                         ref='refs/heads/main')
        original = f'repos/{admission.REPOSITORY}/git/ref/heads/initial-pr-canary-authorization'
        self.assertNotIn(original, [call.args[0][0] for call in api.call_args_list])

    def test_rejects_all_quarantined_prs_before_reading_a_reservation(self):
        for number in (1399, 2596, 3647, 3680):
            with self.subTest(number=number):
                intent = {**self.intent, 'number': number}
                intent.pop('planSha256')
                intent['planSha256'] = digest(intent)
                api = Mock()
                with self.assertRaisesRegex(ValueError, 'quarantined'):
                    admission.verify(api, intent, register_sha=self.register, run_id=123,
                                     attempt=1, main_sha=self.main, event_name='workflow_dispatch',
                                     ref='refs/heads/main')
                api.assert_not_called()

    def test_rejects_other_run_or_attempt(self):
        with self.assertRaisesRegex(ValueError, 'no pre-consumed reservation'):
            self.verify(run_id=124)
        with self.assertRaisesRegex(ValueError, 'invalid canary runtime'):
            self.verify(attempt=2)

    def test_rejects_second_reservation_even_for_another_target(self):
        self.entries.append({**self.reservation, 'runId': 124, 'number': 43})
        with self.assertRaisesRegex(ValueError, 'invalid authorization register schema'):
            self.verify()

    def test_rejects_changed_head_and_mutated_plan(self):
        self.reservation['headSha'] = 'd' * 40
        with self.assertRaisesRegex(ValueError, 'no pre-consumed reservation'):
            self.verify()
        self.intent['headSha'] = 'd' * 40
        with self.assertRaisesRegex(ValueError, 'invalid retained PR intent'):
            self.verify()

    def test_rejects_ref_movement_after_pinned_read(self):
        self.refs = iter([self.register, 'd' * 40])
        with self.assertRaisesRegex(ValueError, 'authorization ref changed'):
            self.verify()
