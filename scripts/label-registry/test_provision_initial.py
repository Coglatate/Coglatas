import unittest
from copy import deepcopy
from unittest.mock import patch

from provision_initial import GitHub, INITIAL, apply, desired_labels, make_plan
from validate import LABEL_DIR, read_json

REGISTRY = read_json(LABEL_DIR / 'registry.json')


class FakeGitHub:
    def __init__(self, labels=None):
        self.records = deepcopy(labels or [])
        self.writes = []
        self.fail = False

    def repository_id(self):
        return 123

    def labels(self):
        return deepcopy(self.records)

    def create(self, label):
        self.writes.append(label['name'])
        if self.fail:
            raise RuntimeError('unknown write outcome')
        self.records.append(deepcopy(label))


class ProvisionTests(unittest.TestCase):
    def setUp(self):
        self.api = FakeGitHub([{'name': 'ci', 'color': 'abcdef', 'description': 'protected'}])
        self.plan = make_plan(REGISTRY, self.api.repository_id(), self.api.labels())
        self.receipts = []

    def apply(self, budget=5, plan=None, approved=None):
        selected = plan or self.plan
        apply(selected, REGISTRY, self.api, approved or selected['planSha256'], budget, self.receipts.append)

    def test_create_and_repeat_is_noop_with_new_plan(self):
        self.apply()
        self.assertEqual(len(self.api.writes), len(INITIAL))
        self.assertEqual(self.receipts[-1]['event'], 'complete')
        self.assertEqual(self.api.records[0]['name'], 'ci')
        again = make_plan(REGISTRY, 123, self.api.labels())
        self.apply(plan=again)
        self.assertEqual(len(self.api.writes), len(INITIAL))

    def test_budget_creates_bounded_partial_batch(self):
        self.apply(budget=1)
        self.assertEqual(len(self.api.writes), 1)
        self.assertEqual(self.receipts[-1]['event'], 'partial')
        self.assertEqual(self.receipts[-1]['remaining'], 4)

    def test_wrong_hash_or_changed_state_fails_before_writing(self):
        with self.assertRaises(ValueError):
            self.apply(approved='wrong')
        self.api.records.append(desired_labels(REGISTRY)[0])
        with self.assertRaises(ValueError):
            self.apply()
        self.assertEqual(self.api.writes, [])

    def test_name_or_metadata_conflict_blocks_all_writes(self):
        conflicting = desired_labels(REGISTRY)[0]
        conflicting['color'] = '000000'
        self.api.records.append(conflicting)
        plan = make_plan(REGISTRY, 123, self.api.labels())
        with self.assertRaises(ValueError):
            self.apply(plan=plan)
        self.assertEqual(self.api.writes, [])

    def test_uncertain_write_stops_and_records_receipt(self):
        self.api.fail = True
        with self.assertRaises(RuntimeError):
            self.apply()
        self.assertEqual(len(self.api.writes), 1)
        self.assertEqual(self.receipts[-1]['event'], 'write-outcome-uncertain')

    def test_invalid_budget_and_duplicate_inventory_fail(self):
        with self.assertRaises(ValueError):
            self.apply(budget=0)
        duplicate = self.api.records[0].copy()
        duplicate['name'] = 'CI'
        with self.assertRaises(ValueError):
            make_plan(REGISTRY, 123, self.api.records + [duplicate])

    def test_conflict_after_preflight_stops_without_create(self):
        original = self.api.labels
        calls = 0
        def changed_labels():
            nonlocal calls
            calls += 1
            records = original()
            if calls >= 2:
                conflicting = desired_labels(REGISTRY)[0]
                conflicting['color'] = '000000'
                records.append(conflicting)
            return records
        self.api.labels = changed_labels
        with self.assertRaises(RuntimeError):
            self.apply()
        self.assertEqual(self.api.writes, [])
        self.assertEqual(self.receipts[-1]['event'], 'conflict')

    def test_lost_write_response_does_not_claim_creation(self):
        def create_then_timeout(label):
            self.api.writes.append(label['name'])
            self.api.records.append(deepcopy(label))
            raise RuntimeError('response lost')
        self.api.create = create_then_timeout
        with self.assertRaises(RuntimeError):
            self.apply()
        self.assertEqual(self.receipts[-1]['event'], 'write-outcome-uncertain')
        self.assertEqual(self.receipts[-1]['observed'], 'matching')
        self.assertFalse(any(entry['event'] == 'created-and-verified' for entry in self.receipts))

    @patch('provision_initial.time.sleep')
    @patch('provision_initial.subprocess.run')
    def test_denied_reads_retry_but_denied_write_is_not_retried(self, run, sleep):
        run.return_value.returncode = 1
        with self.assertRaises(RuntimeError):
            GitHub().labels()
        self.assertEqual(run.call_count, 3)
        run.reset_mock()
        with self.assertRaises(RuntimeError):
            GitHub().create(desired_labels(REGISTRY)[0])
        self.assertEqual(run.call_count, 1)


if __name__ == '__main__':
    unittest.main()
