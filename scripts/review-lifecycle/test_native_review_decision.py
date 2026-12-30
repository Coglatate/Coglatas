import json
import unittest
from types import SimpleNamespace

import native_review_decision as native


def snapshot(**updates):
    result = {'number': 42, 'state': 'OPEN', 'isDraft': False, 'headRefOid': 'a' * 40,
              'updatedAt': '2026-12-25T00:00:00Z', 'reviewDecision': 'REVIEW_REQUIRED'}
    result.update(updates)
    return result


def runner(pr=None, repo_id=native.REPOSITORY_ID, errors=None):
    data = {'data': {'repository': {'databaseId': repo_id, 'pullRequest': pr or snapshot()}}}
    if errors:
        data['errors'] = errors
    return lambda *args, **kwargs: SimpleNamespace(stdout=json.dumps(data))


class NativeDecisionTests(unittest.TestCase):
    def test_native_decisions_project(self):
        for decision, label in [('APPROVED', 'review: approved'), ('CHANGES_REQUESTED', 'review: changes-requested'), ('REVIEW_REQUIRED', 'review: required')]:
            with self.subTest(decision=decision):
                pr = snapshot(reviewDecision=decision)
                self.assertEqual(native.project(pr, pr)['proposedLabel'], label)

    def test_null_is_unknown_not_approval_or_required(self):
        pr = snapshot(reviewDecision=None)
        self.assertEqual(native.project(pr, pr)['status'], 'unknown')
        self.assertIsNone(native.project(pr, pr)['proposedLabel'])

    def test_lifecycle_precedes_decision(self):
        for state in ('CLOSED', 'MERGED'):
            pr = snapshot(state=state, reviewDecision='APPROVED')
            self.assertIsNone(native.project(pr, pr)['proposedLabel'])
        pr = snapshot(isDraft=True, reviewDecision='APPROVED')
        self.assertEqual(native.project(pr, pr)['proposedLabel'], 'review: deferred')

    def test_changes_between_reads_are_unknown(self):
        a = snapshot()
        for change in ({'headRefOid': 'b' * 40}, {'reviewDecision': 'APPROVED'}, {'updatedAt': 'later'}, {'state': 'CLOSED'}):
            self.assertEqual(native.project(a, snapshot(**change))['status'], 'unknown')

    def test_snapshot_validates_repository_identity_and_completeness(self):
        self.assertEqual(native.read_snapshot(42, runner())['number'], 42)
        for run in (runner(repo_id=1), runner(snapshot(number=43)), runner(snapshot(headRefOid='bad')),
                    runner(snapshot(reviewDecision='UNKNOWN')), runner(errors=[{'message': 'denied'}])):
            with self.assertRaises(ValueError):
                native.read_snapshot(42, run)
        with self.assertRaises(ValueError):
            native.read_snapshot(True, runner())


if __name__ == '__main__':
    unittest.main()
