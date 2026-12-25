import unittest
from issue_closure_cleanup import cleanup, digest, REPOSITORY_ID


class Fake:
    def __init__(self):
        self.item = {'repositoryId': REPOSITORY_ID, 'number': 1, 'kind': 'issue', 'nodeId': 'I_1', 'state': 'closed', 'complete': True, 'labels': ['review: required', 'manual']}
        self.deleted = []
        self.events = []
        self.reopen = False
        self.fail = False
        self.owned = True
    def snapshot(self, number):
        return dict(self.item, labels=list(self.item['labels']))
    def acquire(self, plan, sha):
        return {'status': 'durable-fenced-and-attributed' if self.owned else 'unknown', 'planSha256': sha}
    def intent(self, plan, sha):
        self.events.append('intent')
        if self.reopen: self.item['state'] = 'open'
        return {'status': 'durable', 'planSha256': sha}
    def remove(self, number, label):
        self.deleted.append(label)
        if self.fail: raise RuntimeError('unknown outcome')
        self.item['labels'].remove(label)
    def complete(self, sha, after):
        return {'status': 'durable-complete', 'planSha256': sha, 'afterSha256': digest(after)}
    def release(self, sha):
        self.events.append('released')
        return {'status': 'released', 'planSha256': sha}
    def uncertain(self, sha): self.events.append('uncertain')


class CleanupTests(unittest.TestCase):
    def setUp(self):
        self.f = Fake()
        self.policy = {'enabled': True, 'repositoryId': REPOSITORY_ID, 'exclusiveOwnership': True, 'eligibleLabels': ['review: required'], 'mainSha': 'a' * 40}
    def run_cleanup(self, enabled=True):
        return cleanup(1, 'review: required', self.policy, self.f, self.f, self.f, lambda *_: None, enabled)
    def test_disabled(self):
        self.assertEqual(self.run_cleanup(False)['status'], 'disabled')
        self.assertFalse(self.f.deleted)
    def test_targeted_removal_preserves_manual(self):
        self.assertEqual(self.run_cleanup()['status'], 'removal-observed')
        self.assertEqual(self.f.item['labels'], ['manual'])
    def test_unknown_ownership_fails(self):
        self.f.owned = False
        with self.assertRaises(RuntimeError): self.run_cleanup()
        self.assertFalse(self.f.deleted)
    def test_reopen_after_intent_fails_and_keeps_fence(self):
        self.f.reopen = True
        with self.assertRaises(ValueError): self.run_cleanup()
        self.assertEqual(self.f.events, ['intent', 'uncertain'])
        self.assertFalse(self.f.deleted)
    def test_uncertain_write_keeps_fence(self):
        self.f.fail = True
        with self.assertRaises(RuntimeError): self.run_cleanup()
        self.assertEqual(self.f.events, ['intent', 'uncertain'])
    def test_incomplete_evidence_rejected(self):
        self.f.item['complete'] = False
        with self.assertRaises(ValueError): self.run_cleanup()
        self.assertFalse(self.f.deleted)

    def test_shared_snapshot_identity_drift_cannot_change_baseline(self):
        self.f.snapshot = lambda _: self.f.item
        def acquire(plan, sha):
            self.f.item['nodeId'] = 'different'
            return {'status': 'durable-fenced-and-attributed', 'planSha256': sha}
        self.f.acquire = acquire
        with self.assertRaises(ValueError): self.run_cleanup()
        self.assertFalse(self.f.deleted)
        self.assertIn('uncertain', self.f.events)

    def test_acquire_exception_marks_uncertain(self):
        def acquire(*_): raise RuntimeError('fence may have persisted')
        self.f.acquire = acquire
        with self.assertRaises(RuntimeError): self.run_cleanup()
        self.assertEqual(self.f.events, ['uncertain'])
        self.assertFalse(self.f.deleted)

    def test_callback_plan_and_outcome_mutation_cannot_forge_receipt(self):
        def intent(plan, sha):
            plan['snapshot']['nodeId'] = 'forged'
            return {'status': 'durable', 'planSha256': sha}
        self.f.intent = intent
        def complete(sha, after):
            after['labels'].append('forged')
            return {'status': 'durable-complete', 'planSha256': sha, 'afterSha256': digest(after)}
        self.f.complete = complete
        with self.assertRaises(RuntimeError): self.run_cleanup()
        self.assertIn('uncertain', self.f.events)
        self.assertNotIn('released', self.f.events)
