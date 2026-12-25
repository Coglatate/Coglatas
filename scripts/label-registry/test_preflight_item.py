import unittest
from copy import deepcopy

from preflight_item import compare, prestate


def item():
    return {'number': 7, 'node_id': 'I_example', 'state': 'open', 'updated_at': '2026-12-23T12:00:00Z',
            'labels': [{'name': 'bug'}, {'name': 'docs'}]}


class PreflightTests(unittest.TestCase):
    def test_matching_evidence_is_not_a_lock_or_authorization(self):
        expected = prestate(item())
        current = item()
        current['labels'].reverse()
        result = compare(expected, current)
        self.assertTrue(result['evidenceMatches'])
        self.assertEqual(result['reasons'], [])
        self.assertTrue(any('not approval' in value for value in result['limitations']))

    def test_concurrent_label_or_timestamp_changes_are_reported(self):
        expected = prestate(item())
        current = item()
        current['labels'].append({'name': 'manual'})
        current['updated_at'] = '2026-12-23T12:00:01Z'
        result = compare(expected, current)
        self.assertFalse(result['evidenceMatches'])
        self.assertIn('labels-changed', result['reasons'])
        self.assertIn('updated-at-changed', result['reasons'])

    def test_identity_kind_and_lifecycle_changes_are_reported(self):
        expected = prestate(item())
        current = item()
        current.update({'node_id': 'PR_other', 'state': 'closed', 'pull_request': {}})
        reasons = compare(expected, current)['reasons']
        self.assertTrue({'identity-changed', 'item-kind-changed', 'lifecycle-state-changed'} <= set(reasons))

    def test_missing_or_malformed_timestamp_and_identity_never_match(self):
        for field, value in [('node_id', None), ('node_id', '  '), ('updated_at', None),
                             ('updated_at', '2026-02-30T12:00:00Z'), ('updated_at', '2026-12-23T12:00:00+00:00')]:
            current = item()
            current[field] = value
            expected = prestate(current)
            self.assertFalse(expected['evidenceComplete'])
            self.assertIn('identity-or-timestamp-evidence-incomplete', compare(expected, current)['reasons'])

    def test_duplicate_labels_and_invalid_item_are_rejected(self):
        current = item()
        current['labels'].append({'name': 'BUG'})
        with self.assertRaises(ValueError):
            prestate(current)
        current = deepcopy(item())
        current['number'] = 0
        with self.assertRaises(ValueError):
            prestate(current)


if __name__ == '__main__':
    unittest.main()
