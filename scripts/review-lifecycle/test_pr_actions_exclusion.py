import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import review_webhook_worker as worker


class API:
    def __init__(self):
        self.workflows = []
        self.variables = []
        self.active = 0
        self.invalid = None

    def request(self, args):
        path = args[0]
        if self.invalid and self.invalid in path:
            return {}
        if '/actions/workflows?' in path:
            return {'total_count': len(self.workflows), 'workflows': self.workflows}
        if '/actions/variables?' in path:
            return {'total_count': len(self.variables), 'variables': self.variables}
        if '/actions/workflows/initial-pr-triage-canary.yml/runs?' in path:
            return {'total_count': self.active}
        raise AssertionError(path)


class PRExclusionTests(unittest.TestCase):
    def test_absent_workflow_is_compatible_but_checkout_mismatch_fails(self):
        api = API()
        with tempfile.TemporaryDirectory() as directory, patch.object(worker, 'ROOT', Path(directory)):
            worker.external_pr_actions_gate(api)
            path = Path(directory) / '.github/workflows/initial-pr-triage-canary.yml'
            path.parent.mkdir(parents=True)
            path.touch()
            with self.assertRaises(ValueError):
                worker.external_pr_actions_gate(api)

    def test_present_workflow_requires_explicit_false_and_no_runs(self):
        api = API()
        api.workflows = [{'id': 1, 'path': '.github/workflows/initial-pr-triage-canary.yml'}]
        with self.assertRaises(ValueError):
            worker.external_pr_actions_gate(api)
        api.variables = [{'name': 'INITIAL_PR_CANARY_APPLY_ENABLED', 'value': 'true'}]
        with self.assertRaises(ValueError):
            worker.external_pr_actions_gate(api)
        api.variables[0]['value'] = 'false'
        worker.external_pr_actions_gate(api)
        api.active = 1
        with self.assertRaises(ValueError):
            worker.external_pr_actions_gate(api)
        api.active = 0
        api.invalid = '/runs?'
        with self.assertRaises(ValueError):
            worker.external_pr_actions_gate(api)

    def test_incomplete_inventory_and_duplicate_identity_fail_closed(self):
        api = API()
        api.invalid = '/actions/workflows?'
        with self.assertRaises(ValueError):
            worker.external_pr_actions_gate(api)
        api.invalid = None
        api.workflows = [{'id': 1, 'path': 'x'}, {'id': 1, 'path': 'y'}]
        with self.assertRaises(ValueError):
            worker.external_pr_actions_gate(api)


if __name__ == '__main__':
    unittest.main()
