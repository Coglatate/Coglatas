import copy
import unittest

from issue_type_event_policy import EXPECTED, authorizes, load, validate


class IssueTypeEventPolicyTests(unittest.TestCase):
    def test_checked_in_policy_has_exact_bounded_scope(self):
        self.assertEqual(load(), dict(EXPECTED, status='active', enabled=True))
        self.assertTrue(authorizes(load()))
        self.assertFalse(authorizes(EXPECTED))

    def test_enable_or_scope_changes_fail_closed(self):
        for field, value in [('enabled', True), ('enabled', 0), ('status', 'active'), ('repositoryId', 1),
                             ('actions', ['typed', 'untyped', 'edited']),
                             ('labels', ['type: bug', 'type: feature', 'control: do-not-merge']),
                             ('requirements', [])]:
            policy = copy.deepcopy(EXPECTED)
            policy[field] = value
            with self.assertRaises(ValueError):
                validate(policy)

    def test_unknown_or_missing_fields_fail_closed(self):
        policy = copy.deepcopy(EXPECTED)
        policy['trusted'] = True
        with self.assertRaises(ValueError):
            validate(policy)
        del policy['trusted']
        del policy['requirements']
        with self.assertRaises(ValueError):
            validate(policy)

    def test_only_the_exact_active_policy_form_can_authorize_a_future_executor(self):
        self.assertFalse(authorizes(EXPECTED))
        active = dict(EXPECTED, status='active', enabled=True)
        self.assertTrue(authorizes(active))
        active['actions'] = ['typed', 'untyped', 'edited']
        with self.assertRaises(ValueError):
            authorizes(active)
