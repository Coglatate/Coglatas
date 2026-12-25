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


if __name__ == '__main__': unittest.main()
