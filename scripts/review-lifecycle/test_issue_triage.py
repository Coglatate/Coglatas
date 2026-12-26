import unittest
from dataclasses import replace

from issue_triage import IssueEvidence, evaluate_issue

NEW = IssueEvidence(True, True, False, True, None, False, None)


class IssueTriageTests(unittest.TestCase):
    def test_new_issue_requires_triage_and_authorized_reviewer(self):
        result = evaluate_issue(NEW)
        self.assertEqual(result.state, 'review: required')
        self.assertEqual(result.categories, ('review-type: triage',))
        self.assertEqual(result.statuses, ('status: needs-triage',))
        self.assertIn('review-attention: unassigned', result.attention)
        self.assertEqual(evaluate_issue(replace(NEW, authorized_reviewer_assigned=True)).attention, ())
        unknown = evaluate_issue(replace(NEW, authorized_reviewer_assigned=None))
        self.assertIn('review-attention: reconciliation-required', unknown.attention)
        self.assertNotIn('review-attention: unassigned', unknown.attention)

    def test_untrusted_or_missing_decision_never_approves(self):
        issue = replace(NEW, is_new=False, decision='approved', decision_authorized=False, decision_current=True)
        self.assertIsNone(evaluate_issue(issue).state)
        self.assertIsNone(evaluate_issue(replace(issue, decision_authorized=True, decision_current=None)).state)
        self.assertIsNone(evaluate_issue(replace(issue, decision=None)).state)

    def test_authorized_current_decisions_and_reopen(self):
        issue = replace(NEW, is_new=False, decision='approved', decision_authorized=True, decision_current=True, triage_pending=False)
        self.assertEqual(evaluate_issue(issue).state, 'review: approved')
        self.assertEqual(evaluate_issue(replace(issue, decision='completed')).state, 'review: completed')
        self.assertEqual(evaluate_issue(replace(issue, decision_current=False)).state, 'review: re-review-required')
        self.assertEqual(evaluate_issue(replace(issue, decision='not-required')).state, 'review: not-required')
        self.assertEqual(evaluate_issue(replace(issue, decision='deferred')).state, 'review: deferred')

    def test_author_response_and_closed_issue(self):
        issue = replace(NEW, is_new=False, decision='changes-requested', decision_authorized=True, decision_current=True)
        self.assertIn('review-attention: awaiting-author', evaluate_issue(issue).attention)
        self.assertEqual(evaluate_issue(replace(issue, decision='re-review')).state, 'review: re-review-required')
        self.assertIsNone(evaluate_issue(replace(issue, is_open=False)).state)

    def test_conflicts_and_invalid_flags(self):
        self.assertIsNone(evaluate_issue(replace(NEW, decision='approved')).state)
        with self.assertRaises(ValueError):
            evaluate_issue(replace(NEW, is_open='yes'))
        with self.assertRaises(ValueError):
            evaluate_issue(replace(NEW, decision='invented'))


if __name__ == '__main__':
    unittest.main()
