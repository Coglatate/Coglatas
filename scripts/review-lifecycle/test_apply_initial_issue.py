import unittest
from copy import deepcopy
from datetime import datetime, timezone
from urllib.parse import unquote

from apply_initial_issue import run

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
EVENT = {'action': 'opened', 'repository': {'full_name': 'Coglatate/Coglatas'},
         'issue': {'number': 42, 'node_id': 'I_42', 'created_at': '2026-12-24T11:59:00Z',
                   'updated_at': '2026-12-24T11:59:00Z'}}
NAMES = ['review: required', 'review-type: triage', 'status: needs-triage']
REGISTRY = {'status': 'active', 'namespacePolicies': {'test': {'autoAssignable': False, 'protected': False, 'color': 'ABCDEF'}},
            'labels': [{'name': name, 'namespace': 'test', 'lifecycle': 'active', 'description': name, 'automationOwner': 'initial-issue-triage'} for name in NAMES]}


class FakeApi:
    def __init__(self):
        self.item = {'number': 42, 'node_id': 'I_42', 'state': 'open', 'updated_at': '2026-12-24T11:59:00Z',
                     'created_at': '2026-12-24T11:59:00Z'}
        self.labels = [{'name': 'ci'}]
        self.writes = 0
        self.drift = False
        self.reads = 0
        self.fail_write = False

    def __call__(self, args):
        if '--method' in args:
            self.writes += 1
            if self.fail_write:
                raise RuntimeError('failure')
            self.labels.extend({'name': part.split('=', 1)[1]} for part in args if part.startswith('labels[]='))
            return deepcopy(self.labels)
        if '/labels/' in args[0]:
            name = unquote(args[0].split('/labels/', 1)[1])
            return {'name': name, 'color': 'abcdef', 'description': name}
        if '/labels?' in args[0]:
            return deepcopy(self.labels)
        self.reads += 1
        item = deepcopy(self.item)
        if self.drift and self.reads > 1:
            item['state'] = 'closed'
        return item


class InitialIssueTests(unittest.TestCase):
    def execute(self, api, event=EVENT, registry=REGISTRY, apply=True):
        return run(api, registry, event, apply, now=NOW)

    def test_additive_apply_and_repeat_preserves_selector(self):
        api = FakeApi()
        first = self.execute(api)
        self.assertEqual(first['status'], 'applied-and-verified')
        self.assertIn('ci', first['after'])
        self.assertEqual(self.execute(api)['status'], 'unchanged')
        self.assertEqual(api.writes, 1)

    def test_drift_and_existing_classification_skip(self):
        api = FakeApi()
        api.drift = True
        self.assertEqual(self.execute(api)['status'], 'skipped-drift')
        self.assertEqual(api.writes, 0)
        api = FakeApi()
        api.labels.append({'name': 'review: approved'})
        self.assertEqual(self.execute(api)['status'], 'skipped-existing-classification')
        self.assertEqual(api.writes, 0)

    def test_failure_and_policy_gate(self):
        api = FakeApi()
        api.fail_write = True
        self.assertEqual(self.execute(api)['status'], 'write-or-verification-unknown')
        registry = deepcopy(REGISTRY)
        registry['labels'][0]['automationOwner'] = 'other'
        with self.assertRaises(ValueError):
            self.execute(FakeApi(), registry=registry)

    def test_metadata_mismatch_and_stale_item_fail_closed(self):
        api = FakeApi()
        registry = deepcopy(REGISTRY)
        registry['labels'][0]['description'] = 'different'
        with self.assertRaises(ValueError):
            self.execute(api, registry=registry)
        self.assertEqual(api.writes, 0)
        api = FakeApi()
        api.item['updated_at'] = '2026-12-24T12:00:00Z'
        with self.assertRaises(ValueError):
            self.execute(api)
        self.assertEqual(api.writes, 0)

    def test_wrong_repository_stale_event_and_pr_are_rejected(self):
        event = deepcopy(EVENT)
        event['repository']['full_name'] = 'other/repo'
        with self.assertRaises(ValueError):
            self.execute(FakeApi(), event)
        event = deepcopy(EVENT)
        event['issue']['created_at'] = '2026-12-24T11:00:00Z'
        with self.assertRaises(ValueError):
            self.execute(FakeApi(), event)
        api = FakeApi()
        api.item['pull_request'] = {}
        with self.assertRaises(ValueError):
            self.execute(api)


if __name__ == '__main__':
    unittest.main()
