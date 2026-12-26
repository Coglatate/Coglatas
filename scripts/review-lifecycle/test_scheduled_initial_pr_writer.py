import unittest
from unittest.mock import Mock, patch

from lifecycle_additive_ledger import digest
from scheduled_initial_pr_writer import apply_scheduled
from test_actions_label_journal import Store


class ScheduledInitialWriterTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.registry = {'status': 'active'}
        self.retained = {'number': 81, 'registrySha256': digest(self.registry), 'planSha256': 'a' * 64}
        self.verified = {'window': 5, 'windowSeconds': 900, 'mainSha': 'b' * 40, 'candidates': [self.retained]}
        self.post = Mock()
        self.auth = Mock(return_value={'policySha256': 'c' * 64, 'limits': {900: 1, 3600: 4, 86400: 12}})

    def operation(self, apply, *, number=81):
        with patch('scheduled_initial_pr_writer.verify_live', return_value=self.verified), \
                patch('scheduled_initial_pr_writer.apply_one', side_effect=apply):
            return apply_scheduled(Mock(), self.store, self.registry, 1, 2, b'archive', number,
                                   authorize=self.auth, read_native=Mock(), post_label=self.post, clock=lambda: 5000)

    def test_exact_admission_precedes_single_label_and_verified_receipt(self):
        def apply(*args, revision_guard, post_label, **kwargs):
            revision_guard()
            self.assertEqual(self.store.document['records'][0]['outcome'], 'pending')
            post_label(81, 'review: required')
            return {'status': 'applied-and-verified', 'planSha256': 'a' * 64}

        self.operation(apply)
        self.post.assert_called_once_with(81, 'review: required')
        self.assertEqual(self.store.document['records'][0]['outcome'], 'verified')

    def test_attempt_uncertainty_keeps_fence(self):
        def apply(*args, post_label, **kwargs):
            post_label(81, 'review: required')
            return {'status': 'write-or-verification-unknown'}

        self.operation(apply)
        self.assertEqual(self.store.document['records'][0]['outcome'], 'pending')
        with self.assertRaisesRegex(ValueError, 'unresolved'):
            self.operation(apply)
        self.post.assert_called_once()

    def test_changed_authorization_prevents_post(self):
        def apply(*args, post_label, **kwargs):
            self.auth.return_value = {'policySha256': 'd' * 64, 'limits': {900: 1, 3600: 4, 86400: 12}}
            post_label(81, 'review: required')

        with self.assertRaisesRegex(ValueError, 'changed before POST'):
            self.operation(apply)
        self.post.assert_not_called()
        self.assertEqual(self.store.document['records'][0]['outcome'], 'pending')

    def test_unlisted_target_and_proven_drift(self):
        with self.assertRaisesRegex(ValueError, 'not in'):
            self.operation(Mock(), number=82)
        self.operation(lambda *args, **kwargs: {'status': 'skipped-drift'})
        self.post.assert_not_called()
        self.assertEqual(self.store.document['records'][0]['outcome'], 'cancelled-before-post')
