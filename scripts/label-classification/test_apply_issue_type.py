import unittest
import subprocess
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from apply_issue_type import REPO, REPO_ID, definition_allowed, execute, gh, plan, snapshot

NOW = datetime(2026, 12, 25, tzinfo=timezone.utc)
SHA = 'a' * 40
REGISTRY = {'status': 'active', 'namespacePolicies': {'type': {'color': '1D76DB', 'autoAssignable': False,
            'protected': False, 'appliesTo': ['issue', 'pull-request']}}, 'labels': [
                {'name': 'type: bug', 'namespace': 'type', 'description': 'Work type: bug',
                 'lifecycle': 'active', 'automationOwner': 'issue-type-classifier'}]}


class FakeGitHub:
    def __init__(self):
        self.revision = SHA
        self.labels = ['manual']
        self.native = 'Bug'
        self.writes = 0
        self.fail = False
        self.drift = False
        self.observations = 0

    def main_revision(self):
        return self.revision

    def observe(self, number):
        self.observations += 1
        labels = self.labels + (['human-change'] if self.drift and self.observations > 1 else [])
        return {'data': {'rateLimit': {'remaining': 200}, 'repository': {'databaseId': REPO_ID,
                'nameWithOwner': REPO, 'issue': {'id': 'node-123', 'number': number, 'state': 'OPEN',
                'updatedAt': '2026-12-25T00:00:00Z', 'issueType': {'name': self.native} if self.native else None,
                'labels': {'totalCount': len(labels), 'nodes': [{'name': x} for x in labels],
                           'pageInfo': {'hasNextPage': False}}}}}}

    def definition(self, name):
        return {'name': name, 'color': '1d76db', 'description': 'Work type: bug'}

    def add(self, number, name):
        self.writes += 1
        if self.fail:
            raise RuntimeError('timeout after POST')
        self.labels.append(name)


class IssueTypeApplyTests(unittest.TestCase):
    def test_capability_is_exact_label_and_not_namespace_wide(self):
        registry = deepcopy(REGISTRY)
        extra = deepcopy(registry['labels'][0])
        extra['name'] = 'type: dependency'
        registry['labels'].append(extra)
        with self.assertRaises(ValueError):
            definition_allowed(registry, 'type: dependency')
        registry['namespacePolicies']['type']['autoAssignable'] = True
        with self.assertRaises(ValueError):
            definition_allowed(registry, 'type: bug')

    def setUp(self):
        self.api, self.events = FakeGitHub(), []

    def planned(self):
        return plan(self.api, deepcopy(REGISTRY), 123, SHA, NOW)

    def apply(self, proposal, registry=REGISTRY, at=NOW, emit=None):
        return execute(self.api, deepcopy(registry), proposal, proposal['planSha256'], SHA,
                       self.events.append if emit is None else emit, at)

    def test_approved_native_type_writes_once_and_preserves_manual_label(self):
        proposal = self.planned()
        result = self.apply(proposal)
        self.assertEqual(result['status'], 'applied-and-verified')
        self.assertEqual(self.api.labels, ['manual', 'type: bug'])
        self.assertEqual([event['event'] for event in self.events], ['write-started', 'applied-and-verified'])
        self.assertEqual(self.api.writes, 1)
        with self.assertRaises(ValueError):
            self.apply(proposal)  # stale pre-state, never a second POST
        self.assertEqual(self.api.writes, 1)

    def test_unknown_type_and_existing_manual_type_are_not_written(self):
        self.api.native = None
        proposal = self.planned()
        self.assertIsNone(proposal['candidate'])
        self.assertEqual(self.apply(proposal)['status'], 'no-candidate')
        self.api.native = 'Bug'
        self.api.labels.append('type: feature')
        self.assertIsNone(self.planned()['candidate'])
        self.assertEqual(self.api.writes, 0)

    def test_inactive_or_wrong_owner_cannot_plan_a_write(self):
        for change in ({'lifecycle': 'proposed'}, {'automationOwner': 'manual'}, {'automationOwner': None}):
            registry = deepcopy(REGISTRY)
            registry['labels'][0].update(change)
            with self.assertRaises(ValueError):
                plan(self.api, registry, 123, SHA, NOW)
        self.assertEqual(self.api.writes, 0)

    def test_namespace_policy_and_mismatched_metadata_prevent_write(self):
        registry = deepcopy(REGISTRY)
        registry['namespacePolicies']['type']['autoAssignable'] = True
        with self.assertRaises(ValueError):
            plan(self.api, registry, 123, SHA, NOW)
        proposal = self.planned()
        self.api.definition = lambda name: {'name': name, 'color': '000000', 'description': 'Work type: bug'}
        with self.assertRaises(ValueError):
            self.apply(proposal)
        self.assertEqual(self.api.writes, 0)

    def test_forged_plan_and_expired_plan_cannot_write(self):
        proposal = self.planned()
        forged = deepcopy(proposal)
        forged['candidate'] = 'type: feature'
        with self.assertRaises(ValueError):
            self.apply(forged)
        with self.assertRaises(ValueError):
            self.apply(proposal, at=NOW + timedelta(minutes=16))
        self.assertEqual(self.api.writes, 0)

    def test_drift_or_main_change_stops_before_write(self):
        proposal = self.planned()
        self.api.drift = True
        with self.assertRaises(ValueError):
            self.apply(proposal)
        self.api.drift = False
        self.api.revision = 'b' * 40
        with self.assertRaises(ValueError):
            self.apply(proposal)
        self.assertEqual(self.api.writes, 0)

    def test_drift_during_durable_emit_stops_before_post(self):
        for change in ('labels', 'main'):
            with self.subTest(change=change):
                self.api, self.events = FakeGitHub(), []
                proposal = self.planned()
                def emit(event):
                    self.events.append(event)
                    if event['event'] == 'write-started':
                        if change == 'labels':
                            self.api.labels.append('human-change')
                        else:
                            self.api.revision = 'b' * 40
                with self.assertRaises(ValueError):
                    self.apply(proposal, emit=emit)
                self.assertEqual(self.api.writes, 0)
                self.assertEqual(self.events[-1]['event'], 'write-aborted-drift')

    def test_incomplete_graphql_and_rate_budget_fail_closed(self):
        response = self.api.observe(123)
        for modify in ('errors', 'pagination', 'repository', 'rate'):
            value = deepcopy(response)
            if modify == 'errors':
                value['errors'] = [{'message': 'partial'}]
            elif modify == 'pagination':
                value['data']['repository']['issue']['labels']['pageInfo']['hasNextPage'] = True
            elif modify == 'repository':
                value['data']['repository']['databaseId'] = 1
            else:
                value['data']['rateLimit']['remaining'] = 19
            class API:
                def observe(self, number):
                    return value
            with self.assertRaises(ValueError):
                snapshot(API(), 123)

    def test_failed_durable_receipt_prevents_post_and_uncertain_write_is_not_retried(self):
        proposal = self.planned()
        def no_receipt(event):
            raise OSError('disk unavailable')
        with self.assertRaises(OSError):
            self.apply(proposal, emit=no_receipt)
        self.assertEqual(self.api.writes, 0)
        self.api.fail = True
        self.assertEqual(self.apply(proposal)['status'], 'write-outcome-uncertain')
        self.assertEqual(self.api.writes, 1)

    def test_concurrent_change_after_write_reports_drift_without_removal(self):
        proposal = self.planned()
        original_add = self.api.add
        def racing_add(number, name):
            original_add(number, name)
            self.api.labels.append('human-change')
        self.api.add = racing_add
        self.assertEqual(self.apply(proposal)['status'], 'postcondition-drift')
        self.assertEqual(self.events[-1]['event'], 'postcondition-drift')
        self.assertIn('human-change', self.api.labels)
        self.assertEqual(self.api.writes, 1)

    @patch('apply_issue_type.subprocess.run')
    def test_post_timeout_is_not_retried(self, run):
        run.side_effect = subprocess.TimeoutExpired('gh', 30)
        with self.assertRaises(RuntimeError):
            gh(['--method', 'POST', 'repos/example/labels'], '{}')
        self.assertEqual(run.call_count, 1)


if __name__ == '__main__':
    unittest.main()
