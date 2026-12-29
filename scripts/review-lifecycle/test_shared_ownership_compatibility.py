import unittest
from copy import deepcopy

from apply_initial_issue import run
from test_apply_initial_issue import EVENT, NOW, REGISTRY, FakeApi


class SharedOwnershipCompatibilityTests(unittest.TestCase):
    def test_existing_issue_adapter_accepts_review_label_with_shared_owners(self):
        registry = deepcopy(REGISTRY)
        entry = next(item for item in registry['labels'] if item['name'] == 'review: required')
        entry['automationOwners'] = ['initial-issue-triage', 'initial-pr-triage']
        event = deepcopy(EVENT)
        event['repository']['id'] = 1261244608
        result = run(FakeApi(), registry, event, apply=False, now=NOW)
        self.assertEqual(result['status'], 'planned')
        self.assertIn('review: required', result['add'])


if __name__ == '__main__':
    unittest.main()
