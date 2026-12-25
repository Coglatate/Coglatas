import unittest
from dataclasses import replace
from datetime import datetime, timedelta, timezone

from evaluate import Evidence, Review, evaluate

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
BASE = Evidence(True, False, 'author', 'head', (), (), (), 0, True, True, True, 'unsatisfied')


def review(id, state, reviewer='alice', commit='head', changed=False, minutes=0, eligible=True):
    return Review(id, reviewer, state, NOW + timedelta(minutes=minutes), commit, changed, eligible)


class ReviewLifecycleTests(unittest.TestCase):
    def test_new_pr_and_draft(self):
        self.assertEqual(evaluate(BASE).state, 'review: required')
        self.assertIn('review-attention: unassigned', evaluate(BASE).attention)
        self.assertEqual(evaluate(replace(BASE, is_draft=True)).state, 'review: deferred')
        self.assertIsNone(evaluate(replace(BASE, is_open=False)).state)

    def test_request_and_team_request(self):
        for value in (replace(BASE, requested_reviewers=('alice',)), replace(BASE, requested_teams=('team',))):
            result = evaluate(value)
            self.assertEqual(result.state, 'review: pending')
            self.assertIn('review-attention: outstanding-request', result.attention)
            self.assertNotIn('review-attention: unassigned', result.attention)

    def test_review_comments_do_not_supersede_decisions(self):
        value = replace(BASE, reviews=(review(1, 'CHANGES_REQUESTED'), review(2, 'COMMENTED', minutes=1)))
        self.assertEqual(evaluate(value).state, 'review: changes-requested')
        value = replace(value, reviews=value.reviews + (review(3, 'DISMISSED', minutes=2),))
        self.assertIsNone(evaluate(value).state)
        self.assertIn('review-attention: reconciliation-required', evaluate(value).attention)

    def test_changes_requested_and_re_review(self):
        value = replace(BASE, reviews=(review(1, 'CHANGES_REQUESTED'),))
        self.assertIn('review-attention: awaiting-author', evaluate(value).attention)
        self.assertEqual(evaluate(replace(value, reviews=(review(1, 'CHANGES_REQUESTED', changed=True),))).state, 'review: re-review-required')
        unknown = evaluate(replace(value, reviews=(review(1, 'CHANGES_REQUESTED', changed=None),)))
        self.assertIn('review-attention: reconciliation-required', unknown.attention)

    def test_multiple_reviewers_and_later_decision(self):
        value = replace(BASE, reviews=(review(1, 'CHANGES_REQUESTED'), review(2, 'APPROVED', 'bob')),
                        policy='satisfied')
        self.assertEqual(evaluate(value).state, 'review: changes-requested')
        value = replace(value, reviews=value.reviews + (review(3, 'APPROVED', minutes=1),))
        self.assertEqual(evaluate(value).state, 'review: approved')

    def test_policy_cannot_be_replaced_by_approval_or_ci(self):
        value = replace(BASE, reviews=(review(1, 'APPROVED'),), policy='unknown')
        self.assertIsNone(evaluate(value).state)
        self.assertIn('review-attention: reconciliation-required', evaluate(value).attention)
        self.assertEqual(evaluate(replace(value, policy='unsatisfied')).state, 'review: required')
        self.assertEqual(evaluate(replace(value, policy='satisfied')).state, 'review: approved')
        self.assertNotEqual(evaluate(replace(BASE, policy='satisfied')).state, 'review: approved')

    def test_author_approval_and_dismissal_do_not_count(self):
        value = replace(BASE, reviews=(review(1, 'APPROVED', 'author'),), policy='satisfied')
        self.assertNotEqual(evaluate(value).state, 'review: approved')
        value = replace(value, reviews=(review(1, 'APPROVED'), review(2, 'DISMISSED', minutes=1)))
        self.assertNotEqual(evaluate(value).state, 'review: approved')
        value = replace(value, reviews=(review(1, 'APPROVED', eligible=False),))
        self.assertNotEqual(evaluate(value).state, 'review: approved')
        value = replace(value, reviews=(review(1, 'APPROVED', eligible=None),))
        self.assertIsNone(evaluate(value).state)

    def test_stale_approval_is_informational_and_requires_change_evidence(self):
        value = replace(BASE, reviews=(review(1, 'APPROVED', commit='previous', changed=True),), policy='satisfied')
        result = evaluate(value)
        self.assertEqual(result.state, 'review: approved')
        self.assertIn('review-attention: stale-approval', result.attention)
        value = replace(value, reviews=(review(1, 'APPROVED', commit='previous', changed=None),))
        self.assertNotIn('review-attention: stale-approval', evaluate(value).attention)

    def test_threads_and_incomplete_evidence(self):
        value = replace(BASE, reviews=(review(1, 'APPROVED'),), policy='satisfied', unresolved_threads=2)
        self.assertIn('review-attention: unresolved-conversations', evaluate(value).attention)
        self.assertIsNone(evaluate(replace(value, threads_complete=False)).state)
        self.assertIsNone(evaluate(replace(value, reviews_complete=False)).state)
        self.assertIsNone(evaluate(replace(value, requests_complete=False)).state)

    def test_independent_complete_attention_survives_partial_review_evidence(self):
        value = replace(BASE, reviews_complete=False, requested_teams=('team',), unresolved_threads=2)
        result = evaluate(value)
        self.assertIsNone(result.state)
        self.assertEqual(set(result.attention), {'review-attention: outstanding-request',
                                               'review-attention: unresolved-conversations',
                                               'review-attention: reconciliation-required'})
        result = evaluate(replace(value, requests_complete=False, threads_complete=False))
        self.assertEqual(result.attention, ('review-attention: reconciliation-required',))

    def test_only_authorized_exemption(self):
        self.assertEqual(evaluate(replace(BASE, authorized_exemption=True)).state, 'review: not-required')
        self.assertNotEqual(evaluate(BASE).state, 'review: not-required')

    def test_invalid_and_duplicate_evidence_rejected(self):
        with self.assertRaises(ValueError):
            evaluate(replace(BASE, reviews=(review(1, 'APPROVED'), review(1, 'APPROVED'))))
        with self.assertRaises(ValueError):
            evaluate(replace(BASE, unresolved_threads=None))
        with self.assertRaises(ValueError):
            evaluate(replace(BASE, reviews=(replace(review(1, 'APPROVED'), submitted_at=datetime(2026, 1, 1)),)))


if __name__ == '__main__':
    unittest.main()
