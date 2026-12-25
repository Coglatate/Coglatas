import unittest
from unittest.mock import Mock, patch

from apply_initial_pr_canary import GateAPI, require_review
from select_review_batch import COUNT_QUERY


class CanaryGateTests(unittest.TestCase):
    def test_requires_one_matching_independent_approval(self):
        row = {'state': 'approved', 'environments': [{'id': 17, 'name': 'initial-pr-triage-canary'}],
               'user': {'id': 19}}
        require_review(Mock(return_value=[row]), 14, 17, 19, 21)
        with self.assertRaisesRegex(ValueError, 'approval unavailable'):
            require_review(Mock(return_value=[row]), 14, 17, 19, 19)
        for rows in ([], [row, row], [{**row, 'state': 'rejected'}]):
            with self.assertRaisesRegex(ValueError, 'approval unavailable'):
                require_review(Mock(return_value=rows), 14, 17, 19, 21)

    def test_exclusion_credential_api_cannot_post(self):
        gate = GateAPI('fixture-read-token')
        with self.assertRaisesRegex(ValueError, 'only read endpoints'):
            gate.request(['--method', 'POST', 'repos/example/labels'])

    @patch('apply_initial_pr_canary.subprocess.run')
    def test_exclusion_gate_passes_the_fixed_graphql_query(self, run):
        run.return_value = Mock(returncode=0, stdout='{"data": {}}')
        gate = GateAPI('fixture-read-token')
        query = ['graphql', '-f', f'query={COUNT_QUERY}']
        self.assertEqual(gate.request(query), {'data': {}})
        self.assertEqual(run.call_args.args[0], ['gh', 'api', *query])
        self.assertEqual(run.call_args.kwargs['env']['GH_TOKEN'], 'fixture-read-token')
