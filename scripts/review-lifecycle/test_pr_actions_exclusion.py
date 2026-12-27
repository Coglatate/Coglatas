import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import review_webhook_worker as worker


class API:
    def __init__(self):
        self.workflows = []
        self.variables = [{'name': 'REVIEW_RECONCILIATION_ENABLED', 'value': 'false'},
                          {'name': 'REVIEW_THREAD_CANARY_ENABLED', 'value': 'false'}]
        self.active = 0
        self.invalid = None

    def request(self, args):
        path = args[0]
        if path == 'graphql':
            return {'data': {'rateLimit': {'remaining': 500}, 'repository': {'databaseId': worker.REPO_ID,
                    'nameWithOwner': worker.REPO, 'pullRequests': {'totalCount': 1}}}}
        if self.invalid and self.invalid in path:
            return {}
        if '/actions/workflows?' in path:
            return {'total_count': len(self.workflows), 'workflows': self.workflows}
        if '/actions/variables?' in path:
            return {'total_count': len(self.variables), 'variables': self.variables}
        if '/actions/workflows/' in path:
            return {'total_count': self.active}
        raise AssertionError(path)


class PRExclusionTests(unittest.TestCase):
    def setUp(self):
        # Simulate the operator's separately verified checkout and remote inventory per test.
        root = patch.object(worker, 'ROOT', Path(__file__).resolve().parent)
        root.start()
        self.addCleanup(root.stop)
        self.environment = patch.dict(worker.os.environ, {'REVIEW_EXTERNAL_WRITERS_DISABLED': 'true'})
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def test_absent_workflow_is_compatible_but_checkout_mismatch_fails(self):
        api = API()
        with tempfile.TemporaryDirectory() as directory, patch.object(worker, 'ROOT', Path(directory)):
            worker.external_writer_gate(api, include_initial_pr=True)
            path = Path(directory) / '.github/workflows/initial-pr-triage-canary.yml'
            path.parent.mkdir(parents=True)
            path.touch()
            with self.assertRaises(ValueError):
                worker.external_writer_gate(api, include_initial_pr=True)

    def test_present_workflow_requires_explicit_false_and_no_runs(self):
        api = API()
        api.workflows = [{'id': 1, 'path': '.github/workflows/initial-pr-triage-canary.yml'}]
        with self.assertRaises(ValueError):
            worker.external_writer_gate(api, include_initial_pr=True)
        api.variables.append({'name': 'INITIAL_PR_CANARY_APPLY_ENABLED', 'value': 'true'})
        with self.assertRaises(ValueError):
            worker.external_writer_gate(api, include_initial_pr=True)
        api.variables[-1]['value'] = 'false'
        worker.external_writer_gate(api, include_initial_pr=True)
        api.active = 1
        with self.assertRaises(ValueError):
            worker.external_writer_gate(api, include_initial_pr=True)
        api.active = 0
        api.invalid = '/runs?'
        with self.assertRaises(ValueError):
            worker.external_writer_gate(api, include_initial_pr=True)

    def test_ordinary_writer_must_be_disabled_and_drained(self):
        api = API()
        api.workflows = [{'id': 2, 'path': '.github/workflows/ordinary-pr-labels.yml'}]
        with self.assertRaisesRegex(ValueError, 'explicitly disabled'):
            worker.external_writer_gate(api, include_initial_pr=True)
        api.variables.append({'name': 'ORDINARY_PR_LABEL_WRITES_ENABLED', 'value': 'normal'})
        with self.assertRaisesRegex(ValueError, 'explicitly disabled'):
            worker.external_writer_gate(api, include_initial_pr=True)
        api.variables[-1]['value'] = 'false'
        worker.external_writer_gate(api, include_initial_pr=True)
        api.invalid = '/ordinary-pr-labels.yml/runs?'
        with self.assertRaisesRegex(ValueError, 'active or unknown'):
            worker.external_writer_gate(api, include_initial_pr=True)

    def test_incomplete_inventory_and_duplicate_identity_fail_closed(self):
        api = API()
        api.invalid = '/actions/workflows?'
        with self.assertRaises(ValueError):
            worker.external_writer_gate(api, include_initial_pr=True)
        api.invalid = None
        api.workflows = [{'id': 1, 'path': 'x'}, {'id': 1, 'path': 'y'}]
        with self.assertRaises(ValueError):
            worker.external_writer_gate(api, include_initial_pr=True)

    def test_default_gate_does_not_inventory_or_check_itself(self):
        api = API()
        api.invalid = '/actions/workflows?'
        worker.external_writer_gate(api)


if __name__ == '__main__':
    unittest.main()
