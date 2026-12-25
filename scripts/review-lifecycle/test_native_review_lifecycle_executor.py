import unittest

import native_review_lifecycle_executor as executor
from test_native_review_decision import snapshot

LABEL = 'review: changes-requested'


def registry():
    return {'status': 'active', 'labels': [{'name': LABEL, 'namespace': 'review', 'lifecycle': 'active',
            'automationOwner': executor.OWNER, 'description': 'Changes requested'}],
            'namespacePolicies': {'review': {'protected': False, 'autoAssignable': True,
              'appliesTo': ['pull-request'], 'color': 'AABBCC'}}}


class API:
    def __init__(self, state=None, labels=None):
        self.state = state or snapshot(reviewDecision='CHANGES_REQUESTED')
        self.current = list(labels or [])
        self.writes = 0
        self.fail = False
    def snapshot(self, number): return dict(self.state)
    def labels(self, number): return [{'name': label} for label in self.current]
    def definition(self, label): return {'name': label, 'description': 'Changes requested', 'color': 'aabbcc'}
    def add(self, number, label):
        self.writes += 1
        if self.fail: raise RuntimeError('unknown POST outcome')
        self.current.append(label)


class Ledger:
    def __init__(self): self.events = []
    def prepare(self, intent): self.events.append('prepared')
    def complete(self, intent, after): self.events.append('complete')
    def uncertain(self, intent): self.events.append('uncertain')


class ExecutorTests(unittest.TestCase):
    def test_disabled_by_default(self):
        api, log = API(), Ledger()
        self.assertEqual(executor.execute(42, registry(), api, log)['status'], 'disabled')
        self.assertEqual((api.writes, log.events), (0, []))
    def test_write_is_journaled_and_postchecked(self):
        api, log = API(labels=['type: bug']), Ledger()
        self.assertEqual(executor.execute(42, registry(), api, log, True)['status'], 'write-observed')
        self.assertEqual(log.events, ['prepared', 'complete'])
        self.assertEqual(api.current, ['type: bug', LABEL])
    def test_prior_review_label_blocks_transition(self):
        for old in ('review: approved', ' Review: required', 'REVIEW: REQUIRED'):
            api, log = API(labels=[old]), Ledger()
            self.assertEqual(executor.execute(42, registry(), api, log, True)['status'], 'manual-conflict')
            self.assertEqual(api.writes, 0)
    def test_null_closed_and_existing_label_do_not_write(self):
        for state in (snapshot(reviewDecision=None), snapshot(state='CLOSED')):
            api, log = API(state), Ledger()
            executor.execute(42, registry(), api, log, True)
            self.assertEqual(api.writes, 0)
        api, log = API(labels=[LABEL]), Ledger()
        self.assertEqual(executor.execute(42, registry(), api, log, True)['status'], 'unchanged')
    def test_uncertain_write_stays_fenced(self):
        api, log = API(), Ledger()
        api.fail = True
        with self.assertRaises(RuntimeError): executor.execute(42, registry(), api, log, True)
        self.assertEqual(log.events, ['prepared', 'uncertain'])
        self.assertEqual(api.writes, 1)
    def test_durable_intent_failure_prevents_write(self):
        class BrokenLedger(Ledger):
            def prepare(self, intent): raise OSError('storage failed')
        api = API()
        with self.assertRaises(OSError): executor.execute(42, registry(), api, BrokenLedger(), True)
        self.assertEqual(api.writes, 0)

    def test_changed_evidence_after_intent_retains_fence(self):
        api = API()
        class ChangingLedger(Ledger):
            def prepare(self, intent):
                super().prepare(intent)
                api.state['reviewDecision'] = 'APPROVED'
        log = ChangingLedger()
        with self.assertRaises(RuntimeError): executor.execute(42, registry(), api, log, True)
        self.assertEqual((api.writes, log.events), (0, ['prepared', 'uncertain']))
    def test_inactive_ownership_denies_write(self):
        api, log, policy = API(), Ledger(), registry()
        policy['labels'][0]['automationOwner'] = 'someone-else'
        with self.assertRaises(ValueError): executor.execute(42, policy, api, log, True)
        self.assertEqual((api.writes, log.events), (0, []))


if __name__ == '__main__': unittest.main()

