import unittest

from rollback_eligibility import assess_receipt


class RollbackEligibilityTests(unittest.TestCase):
    def test_intended_and_observed_writes_do_not_establish_ownership(self):
        result = assess_receipt([{'event': 'write-started', 'number': 5, 'intendedAdditions': ['type: enhancement']},
                                 {'event': 'write-accepted-and-observed', 'number': 5,
                                  'afterLabels': ['type: enhancement']}])
        self.assertEqual(result['removals'], [])
        self.assertEqual(result['skipped'][0]['reason'], 'attribution-unverified')

    def test_malformed_intent_fails_closed(self):
        with self.assertRaises(ValueError):
            assess_receipt([{'event': 'write-started', 'number': 5, 'intendedAdditions': ['x', 'x']}])


if __name__ == '__main__':
    unittest.main()
