import unittest
import native_review_closed_cleanup as cleanup
from test_native_review_transition import API, Ledger, MAIN, SOURCE, registry


def run(api, ledger, enabled=True, reg=None):
    return cleanup.cleanup(42, reg or registry(), api, ledger, enabled, MAIN, lambda *args: None)


class ClosedCleanupTests(unittest.TestCase):
    def test_closed_and_merged_remove_attributed_only(self):
        for state in ('CLOSED', 'MERGED'):
            api, ledger = API(), Ledger(); api.state['state'] = state
            self.assertEqual(run(api, ledger)['status'], 'removal-observed')
            self.assertEqual(api.current, ['type: bug'])
            self.assertEqual(ledger.records, ['begin', 'remove:before', 'remove:after', 'finish'])
    def test_reopened_and_disabled_do_not_remove(self):
        api, ledger = API(), Ledger()
        self.assertEqual(run(api, ledger)['status'], 'active')
        api.state['state'] = 'CLOSED'
        self.assertEqual(run(api, ledger, False)['status'], 'disabled')
        self.assertEqual(api.operations, [])
    def test_manual_or_unattributed_labels_are_preserved(self):
        api, ledger = API([SOURCE, ' review : manual']), Ledger(); api.state['state'] = 'CLOSED'
        self.assertEqual(run(api, ledger)['status'], 'manual-conflict')
        api, ledger = API(), Ledger(); api.state['state'] = 'CLOSED'; ledger.attributed = False
        with self.assertRaises(RuntimeError): run(api, ledger)
        self.assertEqual(api.operations, [])
    def test_failed_remove_stops_fenced(self):
        api, ledger = API(), Ledger(); api.state['state'] = 'CLOSED'; api.fail_action = 'remove'
        with self.assertRaises(RuntimeError): run(api, ledger)
        self.assertEqual(ledger.records[-1], 'uncertain')
    def test_reopened_after_intent_prevents_removal(self):
        api = API(); api.state['state'] = 'CLOSED'
        class Reopening(Ledger):
            def step(self, digest, number, action, phase):
                result = super().step(digest, number, action, phase)
                if phase == 'before': api.state['state'] = 'OPEN'
                return result
        ledger = Reopening()
        with self.assertRaises(ValueError): run(api, ledger)
        self.assertEqual(api.operations, [])
        self.assertEqual(ledger.records[-1], 'uncertain')

    def test_begin_cannot_mutate_bound_plan(self):
        api = API(); api.state['state'] = 'CLOSED'
        class Mutating(Ledger):
            def begin(self, plan, digest):
                result = super().begin(plan, digest)
                plan['snapshot']['state'] = 'OPEN'
                return result
        ledger = Mutating()
        with self.assertRaises(RuntimeError): run(api, ledger)
        self.assertEqual(api.operations, [])
        self.assertEqual(ledger.records[-1], 'uncertain')

    def test_begin_failure_may_have_persisted_fence(self):
        api = API(); api.state['state'] = 'CLOSED'
        class Interrupted(Ledger):
            def begin(self, plan, digest):
                super().begin(plan, digest)
                raise RuntimeError('interrupted')
        ledger = Interrupted()
        with self.assertRaises(RuntimeError): run(api, ledger)
        self.assertEqual(api.operations, [])
        self.assertEqual(ledger.records, ['begin', 'uncertain'])

    def test_shared_snapshot_and_definition_drift_are_rejected(self):
        for field in ('snapshot', 'definition'):
            class Shared(API):
                def __init__(self):
                    super().__init__(); self.state['state'] = 'CLOSED'
                    self.metadata = super().definition(SOURCE)
                def snapshot(self, number): return self.state
                def definition(self, label): return self.metadata
            api = Shared()
            class Drifting(Ledger):
                def begin(self, plan, digest):
                    result = super().begin(plan, digest)
                    if field == 'snapshot': api.state['headRefOid'] = 'f' * 40
                    else: api.metadata['color'] = 'FFFFFF'
                    return result
            ledger = Drifting()
            with self.subTest(field=field), self.assertRaises(ValueError): run(api, ledger)
            self.assertEqual(api.operations, [])
            self.assertEqual(ledger.records[-1], 'uncertain')


if __name__ == '__main__': unittest.main()
