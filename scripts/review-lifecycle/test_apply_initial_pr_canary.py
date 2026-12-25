import unittest
from unittest.mock import Mock

from apply_initial_pr_canary import GateAPI, require_review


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
