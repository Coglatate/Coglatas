import unittest

import native_review_transition as transition
from test_native_review_decision import snapshot
from test_native_review_lifecycle_executor import API as BaseAPI

SOURCE = 'review: required'
TARGET = 'review: changes-requested'
MAIN = 'a' * 40


def registry():
    return {'status': 'active', 'namespacePolicies': {'review': {
        'protected': False, 'autoAssignable': True, 'manualAssignable': False,
        'cardinality': 'at-most-one', 'transitionOwnership': 'exclusive',
        'appliesTo': ['pull-request'], 'color': 'AABBCC'}},
        'labels': [{'name': label, 'namespace': 'review', 'lifecycle': 'active',
                    'automationOwner': 'native-review-lifecycle', 'description': label}
                   for label in (SOURCE, TARGET)]}


class API(BaseAPI):
    def __init__(self, labels=None):
        super().__init__(snapshot(reviewDecision='CHANGES_REQUESTED'), labels or [SOURCE, 'type: bug'])
        self.operations = []
        self.fail_action = None
    def definition(self, label): return {'name': label, 'description': label, 'color': 'AABBCC'}
    def add(self, number, label):
        self.operations.append(('add', label))
        if self.fail_action == 'add': raise RuntimeError('unknown add')
        self.current.append(label)
    def remove(self, number, label):
        self.operations.append(('remove', label))
        if self.fail_action == 'remove': raise RuntimeError('unknown remove')
        self.current.remove(label)


class Ledger:
    def __init__(self): self.records = []; self.attributed = True; self.fail = None
    def begin(self, plan, digest):
        self.records.append('begin')
        if not self.attributed: return None
        return {'status': 'durable-fenced-and-attributed', 'planSha256': digest, 'number': plan['number'], 'step': 'begin'}
    def step(self, digest, number, action, phase):
        step = action + ':' + phase
        self.records.append(step)
        if self.fail == step: return None
        return {'status': 'durable', 'planSha256': digest, 'number': number, 'step': step}
    def finish(self, digest, number):
        self.records.append('finish')
        return {'status': 'durable-complete', 'planSha256': digest, 'number': number, 'step': 'finish'}
    def uncertain(self, digest, number): self.records.append('uncertain')


def run(api, ledger, reg=None, enabled=True):
    return transition.transition(42, reg or registry(), api, ledger, enabled, MAIN, lambda *args: None)


class TransitionTests(unittest.TestCase):
    def test_transition_uses_attributed_fence_and_receipts(self):
        api, ledger = API(), Ledger()
        self.assertEqual(run(api, ledger)['status'], 'write-observed')
        self.assertEqual(api.operations, [('add', TARGET), ('remove', SOURCE)])
        self.assertEqual(api.current, ['type: bug', TARGET])
        self.assertEqual(ledger.records, ['begin', 'add:before', 'add:after', 'remove:before', 'remove:after', 'finish'])
    def test_disabled_and_missing_exclusive_policy_do_not_write(self):
        api, ledger = API(), Ledger()
        self.assertEqual(run(api, ledger, enabled=False)['status'], 'disabled')
        reg = registry(); del reg['namespacePolicies']['review']['transitionOwnership']
        with self.assertRaises(ValueError): run(api, ledger, reg)
        self.assertEqual(api.operations, [])
    def test_mixed_manual_review_labels_are_preserved(self):
        api, ledger = API([SOURCE, ' Review : custom']), Ledger()
        self.assertEqual(run(api, ledger)['status'], 'manual-conflict')
        self.assertEqual(api.operations, [])
    def test_unattributed_label_is_not_removed(self):
        api, ledger = API(), Ledger(); ledger.attributed = False
        with self.assertRaises(RuntimeError): run(api, ledger)
        self.assertEqual(api.operations, [])
    def test_ledger_plan_mutation_cannot_hide_head_drift(self):
        api = API()
        class MutatingLedger(Ledger):
            def begin(self, plan, digest):
                plan['snapshot']['headRefOid'] = 'b' * 40
                api.state['headRefOid'] = 'b' * 40
                return super().begin(plan, digest)
        ledger = MutatingLedger()
        with self.assertRaises(RuntimeError): run(api, ledger)
        self.assertEqual(api.operations, [])
        self.assertEqual(ledger.records, ['begin', 'uncertain'])
    def test_mutated_plan_or_begin_exception_keeps_uncertainty(self):
        for raises in (False, True):
            api = API()
            class BrokenLedger(Ledger):
                def begin(self, plan, digest):
                    self.records.append('begin')
                    if raises:
                        raise OSError('storage result unknown')
                    plan['beforeLabels'].append('forged')
                    return {'status': 'durable-fenced-and-attributed', 'planSha256': digest,
                            'number': plan['number'], 'step': 'begin'}
            ledger = BrokenLedger()
            with self.subTest(raises=raises), self.assertRaises((OSError, RuntimeError)):
                run(api, ledger)
            self.assertEqual(api.operations, [])
            self.assertEqual(ledger.records, ['begin', 'uncertain'])
    def test_shared_api_snapshot_cannot_hide_head_drift(self):
        class SharedSnapshotAPI(API):
            def snapshot(self, number): return self.state
        api = SharedSnapshotAPI()
        class ChangingLedger(Ledger):
            def begin(self, plan, digest):
                api.state['headRefOid'] = 'b' * 40
                return super().begin(plan, digest)
        ledger = ChangingLedger()
        with self.assertRaises(ValueError): run(api, ledger)
        self.assertEqual(api.operations, [])
        self.assertEqual(ledger.records, ['begin', 'uncertain'])
    def test_shared_definition_cannot_hide_metadata_drift(self):
        class SharedDefinitionAPI(API):
            def __init__(self):
                super().__init__()
                self.definitions = {label: {'name': label, 'description': label, 'color': 'AABBCC'}
                                    for label in (SOURCE, TARGET)}
            def definition(self, label): return self.definitions[label]
        api = SharedDefinitionAPI()
        class ChangingLedger(Ledger):
            def begin(self, plan, digest):
                api.definitions[TARGET]['description'] = 'changed'
                return super().begin(plan, digest)
        ledger = ChangingLedger()
        with self.assertRaises(ValueError): run(api, ledger)
        self.assertEqual(api.operations, [])
        self.assertEqual(ledger.records, ['begin', 'uncertain'])
    def test_interrupted_add_stops_before_removal(self):
        api, ledger = API(), Ledger(); api.fail_action = 'add'
        with self.assertRaises(RuntimeError): run(api, ledger)
        self.assertEqual(api.operations, [('add', TARGET)])
        self.assertEqual(ledger.records[-1], 'uncertain')
    def test_missing_add_receipt_stops_before_removal(self):
        api, ledger = API(), Ledger(); ledger.fail = 'add:after'
        with self.assertRaises(RuntimeError): run(api, ledger)
        self.assertEqual(api.operations, [('add', TARGET)])
        self.assertEqual(ledger.records[-1], 'uncertain')
    def test_interrupted_remove_retains_uncertainty(self):
        api, ledger = API(), Ledger(); api.fail_action = 'remove'
        with self.assertRaises(RuntimeError): run(api, ledger)
        self.assertEqual(ledger.records[-1], 'uncertain')
    def test_changed_label_after_first_write_stops_before_removal(self):
        class Concurrent(API):
            def add(self, number, label):
                super().add(number, label)
                self.current.append('review: manual')
        api, ledger = Concurrent(), Ledger()
        with self.assertRaises(RuntimeError): run(api, ledger)
        self.assertEqual(api.operations, [('add', TARGET)])
        self.assertIn('review: manual', api.current)
        self.assertEqual(ledger.records[-1], 'uncertain')


if __name__ == '__main__': unittest.main()
