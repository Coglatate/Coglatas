import json
import unittest
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path

from live_issue_initial import ALLOWED, REPO, REPO_ID, registry_definitions, run

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
POLICY = json.loads((ROOT / '.github/labels/initial-issue-policy.json').read_text(encoding='utf-8'))
POLICY['enabled'] = True
NOW = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)


class FakeAPI:
    def __init__(self):
        self.issue = {'number': 4, 'node_id': 'I_example', 'state': 'open',
                      'created_at': '2026-12-24T11:55:00Z', 'updated_at': '2026-12-24T11:55:00Z'}
        self.item_labels = [{'name': 'manual'}]
        _, definitions = registry_definitions(REGISTRY, POLICY)
        self.repository_labels = [{'name': name, **value} for name, value in definitions.items()]
        self.writes = []
        self.change_on_second_read = False
        self.read_count = 0
        self.fail_write = False

    def get(self, endpoint, paginated=False):
        if endpoint == f'repos/{REPO}':
            return {'id': REPO_ID, 'full_name': REPO}
        if endpoint == f'repos/{REPO}/labels?per_page=100':
            return deepcopy(self.repository_labels)
        if endpoint.endswith('/issues/4/labels?per_page=100'):
            return deepcopy(self.item_labels)
        if endpoint.endswith('/issues/4'):
            self.read_count += 1
            result = deepcopy(self.issue)
            if self.change_on_second_read and self.read_count == 2:
                result['updated_at'] = '2026-12-24T11:59:00Z'
            return result
        raise AssertionError('unexpected endpoint')

    def add(self, number, labels):
        self.writes.append((number, list(labels)))
        if self.fail_write:
            raise RuntimeError('uncertain')
        self.item_labels.extend({'name': label} for label in labels)


class InitialIssueTests(unittest.TestCase):
    def setUp(self):
        self.api = FakeAPI()
        self.receipts = []

    def execute(self, policy=POLICY):
        return run(self.api, 4, 'I_example', NOW, REGISTRY, policy, self.receipts.append)

    def test_initial_addition_preserves_manual_label_and_is_idempotent(self):
        result = self.execute()
        self.assertEqual(set(result['added']), ALLOWED)
        self.assertIn('manual', result['afterLabels'])
        self.assertEqual(self.receipts[0]['event'], 'before-write')
        self.assertEqual(self.execute()['status'], 'unchanged')
        self.assertEqual(len(self.api.writes), 1)

    def test_disabled_policy_or_bad_registry_hash_fails_closed(self):
        for key, value in [('enabled', False), ('registrySha256', 'wrong')]:
            policy = deepcopy(POLICY)
            policy[key] = value
            with self.assertRaises(ValueError):
                self.execute(policy)
        self.assertEqual(self.api.writes, [])

    def test_other_review_state_or_concurrent_change_blocks_write(self):
        self.api.item_labels.append({'name': 'review: approved'})
        with self.assertRaises(ValueError):
            self.execute()
        self.api.item_labels.pop()
        self.api.change_on_second_read = True
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.api.writes, [])

    def test_other_manual_status_is_preserved(self):
        self.api.item_labels.append({'name': 'status: on-hold'})
        result = self.execute()
        self.assertNotIn('status: needs-triage', result['added'])
        self.assertIn('status: on-hold', result['afterLabels'])

    def test_missing_label_or_bad_identity_blocks_write(self):
        self.api.repository_labels.pop()
        with self.assertRaises(ValueError):
            self.execute()
        self.api = FakeAPI()
        with self.assertRaises(ValueError):
            run(self.api, 4, 'I_other', NOW, REGISTRY, POLICY, self.receipts.append)
        self.assertEqual(self.api.writes, [])

    def test_label_metadata_drift_blocks_write(self):
        self.api.repository_labels[0]['color'] = '000000'
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.api.writes, [])

    def test_stale_or_closed_issue_blocks_write(self):
        self.api.issue['created_at'] = '2026-12-23T11:55:00Z'
        with self.assertRaises(ValueError):
            self.execute()
        self.api.issue['state'] = 'closed'
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.api.writes, [])

    def test_write_failure_records_uncertainty_without_retry(self):
        self.api.fail_write = True
        with self.assertRaises(RuntimeError):
            self.execute()
        self.assertEqual(len(self.api.writes), 1)
        self.assertEqual(self.receipts[-1]['event'], 'write-outcome-uncertain')


if __name__ == '__main__':
    unittest.main()
