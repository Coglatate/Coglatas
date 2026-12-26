import copy
import json
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from deadlines import calculate, validate_policy

POLICY = json.loads(Path(__file__).with_name('deadline-policy.json').read_text())
START = datetime(2026, 1, 1, tzinfo=timezone.utc)


def calculate_at(hours, **kwargs):
    return calculate(POLICY, kind=kwargs.pop('kind', 'initial-pr-review'), start=kwargs.pop('start', START),
                     now=START + timedelta(hours=hours), is_open=kwargs.pop('is_open', True),
                     is_draft=kwargs.pop('is_draft', False), is_deferred=kwargs.pop('is_deferred', False), **kwargs)


class DeadlineTests(unittest.TestCase):
    def test_thresholds_and_priority(self):
        self.assertEqual(calculate_at(48).status, 'active')
        self.assertEqual(calculate_at(48.01).status, 'overdue')
        self.assertEqual(calculate_at(13, priority='p0').status, 'overdue')
        self.assertEqual(calculate_at(25, priority='p1').status, 'overdue')
        self.assertEqual(calculate_at(49, priority='p2').status, 'overdue')
        self.assertEqual(calculate_at(73, kind='initial-issue-triage').status, 'overdue')
        self.assertEqual(calculate_at(73, kind='review-request').status, 'overdue')
        self.assertEqual(calculate_at(49, kind='re-review').status, 'overdue')

    def test_exclusions_and_unknown(self):
        for values in ({'is_open': False}, {'is_draft': True}, {'is_deferred': True}):
            self.assertEqual(calculate_at(1000, **values).status, 'excluded')
        self.assertEqual(calculate_at(1, start=None).status, 'unknown')
        self.assertEqual(calculate_at(1, start=START + timedelta(hours=2)).status, 'unknown')
        self.assertEqual(calculate_at(73, start=START + timedelta(hours=50)).status, 'active')

    def test_utc_elapsed_time_across_daylight_saving(self):
        policy = copy.deepcopy(POLICY)
        policy['timeZone'] = 'America/New_York'
        start = datetime(2026, 3, 7, 15, tzinfo=timezone.utc)
        result = calculate(policy, kind='initial-pr-review', start=start, now=start + timedelta(hours=49),
                           is_open=True, is_draft=False, is_deferred=False)
        self.assertEqual(result.status, 'overdue')
        self.assertEqual(result.deadline_utc, '2026-03-09T15:00:00+00:00')
        self.assertEqual(result.deadline_local, '2026-03-09T11:00:00-04:00')

    def test_invalid_inputs_fail(self):
        with self.assertRaises(ValueError):
            calculate_at(2, start=datetime(2026, 1, 1))
        policy = copy.deepcopy(POLICY)
        policy['hours']['initial-pr-review'] = True
        with self.assertRaises(ValueError):
            validate_policy(policy)
        policy['hours']['initial-pr-review'] = 48
        policy['timeZone'] = 'not/a-zone'
        with self.assertRaises(ValueError):
            validate_policy(policy)
        with self.assertRaises(ValueError):
            calculate_at(1, priority='critical')


if __name__ == '__main__':
    unittest.main()
