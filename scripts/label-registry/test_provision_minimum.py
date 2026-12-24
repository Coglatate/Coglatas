import unittest
from copy import deepcopy

from provision_minimum import MINIMUM, execute


def registry():
    return {'status': 'active', 'namespacePolicies': {
        'example': {'color': 'ABCDEF', 'protected': False}},
        'labels': [{'name': name, 'namespace': 'example', 'description': name,
                    'lifecycle': 'active'} for name in sorted(MINIMUM)]}


class FakeGitHub:
    def __init__(self, labels=(), fail_after=None):
        self.labels = list(labels)
        self.fail_after = fail_after
        self.writes = 0

    def __call__(self, args):
        if '--method' not in args:
            return deepcopy(self.labels)
        if self.writes == self.fail_after:
            raise RuntimeError('permission denied')
        fields = dict(value.split('=', 1) for value in args if '=' in value and not value.startswith('repos/'))
        self.labels.append(fields)
        self.writes += 1
        return fields


class ProvisionTests(unittest.TestCase):
    def test_dry_run_and_activation_gate(self):
        reg = registry()
        reg['status'] = 'proposed'
        api = FakeGitHub()
        self.assertTrue(execute(reg, {'entries': []}, api)['complete'])
        with self.assertRaises(ValueError):
            execute(reg, {'entries': []}, api, True)
        self.assertEqual(api.writes, 0)

    def test_apply_verify_and_repeat(self):
        api = FakeGitHub()
        first = execute(registry(), {'entries': []}, api, True)
        self.assertEqual([x['result'] for x in first['receipts']], ['created-and-verified'] * 3)
        second = execute(registry(), {'entries': []}, api, True)
        self.assertEqual(api.writes, 3)
        self.assertTrue(all(x['result'] == 'unchanged' for x in second['receipts']))

    def test_conflict_stops_before_any_write(self):
        name = sorted(MINIMUM)[0]
        api = FakeGitHub([{'name': name, 'color': '000000', 'description': name}])
        with self.assertRaises(ValueError):
            execute(registry(), {'entries': []}, api, True)
        self.assertEqual(api.writes, 0)

    def test_partial_failure_keeps_receipts(self):
        api = FakeGitHub(fail_after=1)
        result = execute(registry(), {'entries': []}, api, True)
        self.assertFalse(result['complete'])
        self.assertEqual([x['result'] for x in result['receipts']], ['created-and-verified', 'failed'])


if __name__ == '__main__':
    unittest.main()
