import unittest
from reconcile import plan_reconciliation, snapshot_matches


class ReviewReconciliationTests(unittest.TestCase):
    def test_only_known_derived_labels_are_planned_for_removal(self):
        current = ['review: required', 'review: approved', 'review-attention: overdue',
                   'control: do-not-merge', 'ci', 'priority: p0', 'manual-label']
        plan = plan_reconciliation(current, is_open=True, primary='review: changes-requested',
                                   attention=['review-attention: awaiting-author'], evidence_complete=True)
        self.assertEqual(set(plan.remove), {'review: required', 'review: approved', 'review-attention: overdue'})
        self.assertEqual(set(plan.add), {'review: changes-requested', 'review-attention: awaiting-author'})
        self.assertFalse(plan.executable)
        self.assertTrue(snapshot_matches(plan, list(reversed(current))))
        self.assertFalse(snapshot_matches(plan, current + ['new-manual-label']))
        self.assertFalse(snapshot_matches(plan, ['Review: required'] + current[1:]))

    def test_incomplete_evidence_and_closed_items_never_remove(self):
        current = ['review: approved', 'manual-label']
        for options in ({'is_open': True, 'evidence_complete': False, 'primary': 'review: required'},
                        {'is_open': True, 'evidence_complete': True, 'primary': None},
                        {'is_open': False, 'evidence_complete': True, 'primary': 'review: completed'}):
            plan = plan_reconciliation(current, attention=[], **options)
            self.assertEqual(plan.add, ())
            self.assertEqual(plan.remove, ())

    def test_unknown_review_label_is_not_deleted(self):
        plan = plan_reconciliation(['review: future-state'], is_open=True, primary='review: required',
                                   attention=[], evidence_complete=True)
        self.assertEqual(plan.status, 'manual-review')
        self.assertEqual(plan.remove, ())

    def test_case_insensitive_labels_and_validation(self):
        plan = plan_reconciliation(['Review: Required', 'manual'], is_open=True, primary='review: required',
                                   attention=[], evidence_complete=True)
        self.assertEqual(plan.add, ())
        self.assertEqual(plan.remove, ())
        with self.assertRaises(ValueError):
            plan_reconciliation(['ci', 'CI'], is_open=True, primary='review: required', attention=[], evidence_complete=True)
        with self.assertRaises(ValueError):
            plan_reconciliation([], is_open=True, primary='review: invented', attention=[], evidence_complete=True)
        with self.assertRaises(ValueError):
            plan_reconciliation([], is_open=True, primary='review: approved', attention=['control: do-not-merge'], evidence_complete=True)


if __name__ == '__main__':
    unittest.main()
