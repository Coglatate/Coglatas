import base64
from copy import deepcopy
import json
import unittest

from actions_label_journal import GitHubJournal, PATH, REF, finish, reserve


class Store:
    def __init__(self):
        self.head = 'a' * 40
        self.document = {'version': 1, 'records': []}

    def read(self):
        return self.head, deepcopy(self.document)

    def compare_and_swap(self, head, document):
        if head != self.head:
            raise ValueError('head changed')
        self.head = 'b' * 40 if head == 'a' * 40 else 'c' * 40
        self.document = deepcopy(document)
        return self.head


class JournalTests(unittest.TestCase):
    def test_quota_includes_cancelled_reservations_across_policies(self):
        store = Store()
        limits = {900: 1, 3600: 4, 86400: 12}
        head = reserve(store, '1' * 64, '2' * 64, 40, 5000, limits)
        finish(store, head, '1' * 64, 'cancelled-before-post')
        with self.assertRaisesRegex(ValueError, 'quota'):
            reserve(store, '3' * 64, '4' * 64, 41, 5100, limits)

    def test_uncertain_result_preserves_fence_after_restart(self):
        store = Store()
        limits = {900: 1, 3600: 4, 86400: 12}
        head = reserve(store, '1' * 64, '2' * 64, 40, 5000, limits)
        with self.assertRaises(ValueError):
            finish(store, head, '3' * 64, 'verified')
        with self.assertRaisesRegex(ValueError, 'unresolved'):
            reserve(store, '3' * 64, '4' * 64, 41, 10000, limits)

    def test_mutation_has_exact_head_and_loss_is_not_retried(self):
        called = []

        def request(args, payload):
            called.append((args, json.loads(payload)))
            raise RuntimeError('lost response')

        journal = GitHubJournal(request)
        with self.assertRaisesRegex(RuntimeError, 'lost response'):
            journal.compare_and_swap('a' * 40, {'version': 1, 'records': []})
        self.assertEqual(len(called), 1)
        inputs = called[0][1]['variables']['input']
        self.assertEqual(inputs['expectedHeadOid'], 'a' * 40)
        self.assertEqual(inputs['branch']['branchName'], REF)
        update = inputs['fileChanges']['additions'][0]
        self.assertEqual(update['path'], PATH)
        self.assertEqual(json.loads(base64.b64decode(update['contents'])), {'version': 1, 'records': []})

    def test_completed_operation_cannot_replay_after_quota_windows_expire(self):
        store = Store()
        limits = {900: 1, 3600: 4, 86400: 12}
        head = reserve(store, '1' * 64, '2' * 64, 40, 5000, limits)
        finish(store, head, '1' * 64, 'verified')
        verified = store.read()

        with self.assertRaisesRegex(ValueError, 'already has a reservation'):
            reserve(store, '1' * 64, '2' * 64, 40, 100000, limits)
        self.assertEqual(store.read(), verified)

    def test_lost_reservation_response_after_commit_blocks_next_run(self):
        class LostResponseAfterCommit(Store):
            def compare_and_swap(self, head, document):
                super().compare_and_swap(head, document)
                raise RuntimeError('lost response after commit')

        store = LostResponseAfterCommit()
        limits = {900: 1, 3600: 4, 86400: 12}
        with self.assertRaisesRegex(RuntimeError, 'lost response after commit'):
            reserve(store, '1' * 64, '2' * 64, 40, 5000, limits)

        restarted = Store()
        restarted.head, restarted.document = store.read()
        with self.assertRaisesRegex(ValueError, 'unresolved'):
            reserve(restarted, '3' * 64, '2' * 64, 41, 100000, limits)
        self.assertEqual(restarted.read(), store.read())

    def test_reader_pins_file_to_observed_oid(self):
        def request(args):
            endpoint = args[0]
            if '/git/ref/' in endpoint:
                return {'ref': f'refs/heads/{REF}', 'object': {'type': 'commit', 'sha': 'a' * 40}}
            self.assertTrue(endpoint.endswith('?ref=' + 'a' * 40))
            return {'path': PATH, 'type': 'file', 'encoding': 'base64',
                    'content': base64.b64encode(b'{"version":1,"records":[]}').decode()}

        self.assertEqual(GitHubJournal(request).read(), ('a' * 40, {'version': 1, 'records': []}))
