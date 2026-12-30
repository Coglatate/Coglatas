import unittest
from copy import deepcopy

from plan_sync import legacy_snapshot_names, plan_sync


class PlanSyncTests(unittest.TestCase):
    def setUp(self):
        self.registry = {
            'namespacePolicies': {'area': {'color': 'ABCDEF', 'protected': False},
                                  'control': {'color': 'B60205', 'protected': True}},
            'labels': [{'name': 'area: example', 'namespace': 'area', 'description': 'Example'},
                       {'name': 'control: gate', 'namespace': 'control', 'description': 'Gate'}],
        }
        self.dispositions = {'entries': [{'name': 'old'}]}

    def test_creations_and_legacy_preservation(self):
        plan = plan_sync(self.registry, self.dispositions, [])
        self.assertEqual(len(plan['create']), 2)
        self.assertEqual(plan['delete'], [])
        self.assertEqual(plan['legacyRetained'], ['old'])
        self.assertFalse(plan['executable'])

    def test_drift_and_protected_conflicts(self):
        observed = [{'name': 'area: example', 'color': '123456', 'description': 'Old'},
                    {'name': 'control: gate', 'color': '123456', 'description': 'Gate'}]
        plan = plan_sync(self.registry, self.dispositions, observed)
        self.assertEqual(len(plan['update']), 1)
        self.assertEqual(len(plan['conflicts']), 1)
        self.assertEqual(plan['delete'], [])

    def test_case_collision_is_not_a_rename(self):
        plan = plan_sync(self.registry, self.dispositions,
                         [{'name': 'AREA: EXAMPLE', 'color': 'abcdef', 'description': 'Example'}])
        self.assertEqual(len(plan['conflicts']), 1)
        self.assertEqual(plan['update'], [])

    def test_exact_match_and_invalid_observations(self):
        observed = [{'name': 'area: example', 'color': 'abcdef', 'description': 'Example'}]
        self.assertEqual(plan_sync(self.registry, self.dispositions, observed)['unchanged'], ['area: example'])
        with self.assertRaises(ValueError):
            plan_sync(self.registry, self.dispositions, observed + deepcopy(observed))
        with self.assertRaises(ValueError):
            plan_sync(self.registry, self.dispositions, [{'name': 'x', 'color': 'invalid'}])

    def test_existing_canonical_labels_are_not_legacy_drift(self):
        observed = [{'name': 'area: example'}, {'name': 'old'}, {'name': 'CONTROL: GATE'}]
        self.assertEqual(legacy_snapshot_names(self.registry, observed), ['old'])


if __name__ == '__main__':
    unittest.main()
