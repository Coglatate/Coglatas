import json
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from apply_initial_pr_canary import (
    ACTIVE_STATUSES, COMPETING_WORKFLOWS, ENVIRONMENT, REPOSITORY,
    require_competing_workflows_off, require_review,
)


class CanaryGateTests(unittest.TestCase):
    def test_accepts_exact_owner_even_for_owner_initiated_run(self):
        owner = 19
        row = {'state': 'approved', 'environments': [{'id': 17, 'name': ENVIRONMENT}],
               'user': {'id': owner}}
        api = Mock(return_value=[row])
        with patch.dict('os.environ', {'GITHUB_ACTOR_ID': str(owner)}):
            require_review(api, 14, 17, owner)
        api.assert_called_once_with([f'repos/{REPOSITORY}/actions/runs/14/approvals'])

    def test_requires_exact_owner_and_environment_review(self):
        row = {'state': 'approved', 'environments': [{'id': 17, 'name': ENVIRONMENT}],
               'user': {'id': 19}}
        for rows in ([], [row, row], [{**row, 'state': 'rejected'}],
                     [{**row, 'user': {'id': 20}}],
                     [{**row, 'environments': [{'id': 18, 'name': ENVIRONMENT}]}]):
            with self.subTest(rows=rows), self.assertRaisesRegex(ValueError, 'approval unavailable'):
                require_review(Mock(return_value=rows), 14, 17, 19)
        with self.assertRaisesRegex(ValueError, 'environment identity mismatch'):
            require_review(Mock(return_value=[{**row, 'environments': [{'id': 17, 'name': 'other'}]}]),
                           14, 17, 19)

    def disabled_responses(self):
        for workflow_id, name in enumerate(COMPETING_WORKFLOWS, 1):
            workflow = {'path': f'.github/workflows/{name}', 'id': workflow_id, 'state': 'disabled_manually'}
            yield workflow
            for _ in ACTIVE_STATUSES:
                yield {'total_count': 0, 'workflow_runs': []}
            yield workflow

    def test_reads_each_workflow_state_and_all_active_statuses(self):
        api = Mock(side_effect=self.disabled_responses())
        require_competing_workflows_off(api)
        expected = []
        for workflow_id, name in enumerate(COMPETING_WORKFLOWS, 1):
            route = f'repos/{REPOSITORY}/actions/workflows'
            expected.append([f'{route}/{name}'])
            expected.extend([f'{route}/{workflow_id}/runs?status={status}&per_page=1']
                            for status in ACTIVE_STATUSES)
            expected.append([f'{route}/{name}'])
        self.assertEqual([call.args[0] for call in api.call_args_list], expected)

    def test_refuses_enabled_busy_unknown_or_changed_workflow(self):
        for index, response in (
            (0, {'state': 'active', 'id': 1, 'path': f'.github/workflows/{COMPETING_WORKFLOWS[0]}'}),
            (1, {'total_count': 1, 'workflow_runs': [{}]}),
            (2, {'total_count': 0}),
            (6, {'state': 'active', 'id': 1, 'path': f'.github/workflows/{COMPETING_WORKFLOWS[0]}'}),
            (13, {}),
        ):
            with self.subTest(index=index, response=response):
                responses = list(self.disabled_responses())
                responses[index] = response
                with self.assertRaises(ValueError):
                    require_competing_workflows_off(Mock(side_effect=responses))
        with self.assertRaises(RuntimeError):
            require_competing_workflows_off(Mock(side_effect=RuntimeError('permission denied')))

    def test_workflow_uses_builtin_actions_read_permission(self):
        root = Path(__file__).resolve().parents[2]
        workflow = (root / '.github/workflows/initial-pr-triage-canary.yml').read_text(encoding='utf-8')
        apply = workflow.split('\n  apply:\n', 1)[1]
        self.assertIn('actions: read', apply)
        self.assertIn('GH_TOKEN: ${{ github.token }}', apply)
        self.assertNotIn('actions: write', apply)
        self.assertNotIn('PR_CANARY_GATE_TOKEN', workflow)

    def test_alternate_pr_grant_is_apply_only_and_uses_new_pin(self):
        root = Path(__file__).resolve().parents[2]
        workflow_path = '.github/workflows/initial-pr-triage-canary.yml'
        workflow = (root / workflow_path).read_text(encoding='utf-8')
        plan, apply = workflow.split('\n  apply:\n', 1)
        permissions = apply.split('    permissions:\n', 1)[1].split('    steps:\n', 1)[0]
        self.assertEqual({line.strip() for line in permissions.splitlines()},
                         {'actions: read', 'contents: read', 'pull-requests: write'})
        self.assertNotIn(': write', plan)
        self.assertIn('secrets.PR_CANARY_PR_WRITE_REGISTER_SHA', apply)
        self.assertNotIn('secrets.PR_CANARY_REGISTER_SHA', workflow)
        trust = json.loads((root / 'governance/workflow-trust-policy.json').read_text(encoding='utf-8'))
        entries = [entry for entry in trust['write_permissions'] if entry['workflow'] == workflow_path]
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['jobs'], ['apply'])
        self.assertEqual(entries[0]['events'], ['workflow_dispatch'])
        self.assertEqual(entries[0]['permissions'], ['pull-requests:write'])
