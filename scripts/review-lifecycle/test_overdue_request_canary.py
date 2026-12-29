import copy
import json
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from overdue_request_canary import LABEL, OWNER, observation, run
from thread_attention_canary import REPO, REPO_ID

NOW = datetime(2026, 12, 25, 12, tzinfo=timezone.utc)
HEAD = 'a' * 40
POLICY = json.loads(Path(__file__).with_name('deadline-policy.json').read_text())
REGISTRY = {'status': 'active', 'namespacePolicies': {'review-attention': {
    'color': 'D93F0B', 'protected': False, 'appliesTo': ['pull-request']}}, 'labels': [
        {'name': LABEL, 'namespace': 'review-attention', 'description': 'deadline',
         'lifecycle': 'active', 'automationOwner': OWNER}]}


class FakeGitHub:
    def __init__(self):
        self.nodes = [{'__typename': 'ReviewRequestedEvent', 'id': 'event-1',
                       'createdAt': (NOW - timedelta(hours=73)).isoformat(),
                       'requestedReviewer': {'__typename': 'User', 'id': 'user-1'}}]
        self.current_requests = [{'id': 'r1', 'requestedReviewer': {'__typename': 'User', 'id': 'user-1'}}]
        self.current_labels = [{'name': 'manual'}]
        self.is_draft = False
        self.head = HEAD
        self.updated = '2026-12-25T10:00:00Z'
        self.writes = 0
        self.fail = False

    def pr(self):
        return {'id': 'PR_node', 'number': 5, 'state': 'OPEN', 'isDraft': self.is_draft,
                'headRefOid': self.head, 'updatedAt': self.updated}

    def response(self, pr):
        return {'data': {'rateLimit': {'remaining': 100}, 'repository': {
            'databaseId': REPO_ID, 'nameWithOwner': REPO, 'pullRequest': pr}}}

    def requests(self, number, cursor):
        pr = self.pr()
        pr['reviewRequests'] = {'totalCount': len(self.current_requests), 'nodes': copy.deepcopy(self.current_requests),
                                'pageInfo': {'hasNextPage': False, 'endCursor': None}}
        return self.response(pr)

    def timeline(self, number, cursor):
        pr = self.pr()
        pr['timelineItems'] = {'nodes': copy.deepcopy(self.nodes), 'pageInfo': {'hasNextPage': False, 'endCursor': None}}
        return self.response(pr)

    def labels(self, number):
        return copy.deepcopy(self.current_labels)

    def overdue_definition(self):
        return {'name': LABEL, 'color': 'D93F0B', 'description': 'deadline'}

    def add_overdue(self, number):
        self.writes += 1
        if self.fail:
            raise RuntimeError('write uncertain')
        self.current_labels.append({'name': LABEL})
        self.updated = '2026-12-25T10:01:00Z'


class OverdueRequestTests(unittest.TestCase):
    def setUp(self):
        self.api, self.events = FakeGitHub(), []
        self.policy = copy.deepcopy(POLICY)

    def invoke(self, apply=False, registry=REGISTRY, emit=None, revision=None, expected_head=HEAD):
        return run(self.api, 5, registry, self.policy, apply, emit or self.events.append,
                   revision or (lambda: None), now=NOW, expected_head=expected_head)

    def test_proposed_policy_can_plan_but_never_write(self):
        self.assertEqual(self.invoke(expected_head=None)['status'], 'planned')
        with self.assertRaises(ValueError):
            self.invoke(apply=True)
        self.assertEqual(self.api.writes, 0)

    def test_apply_requires_an_exact_matching_approved_head(self):
        self.policy['status'] = 'active'
        for head in (None, 'a' * 39, 'b' * 40):
            with self.subTest(head=head), self.assertRaisesRegex(ValueError, 'approved.*head'):
                self.invoke(apply=True, expected_head=head)
        self.assertFalse(self.events)
        self.assertEqual(self.api.writes, 0)

    def test_approved_policy_adds_only_after_receipt_and_is_idempotent(self):
        self.policy['status'] = 'active'
        self.assertEqual(self.invoke(apply=True)['status'], 'write-accepted-and-observed')
        self.assertEqual(self.events[0]['event'], 'before-write')
        self.assertEqual(self.invoke(apply=True)['status'], 'unchanged')
        self.assertEqual(self.api.writes, 1)

    def test_under_deadline_and_draft_do_not_write_or_remove(self):
        self.policy['status'] = 'active'
        self.api.nodes[0]['createdAt'] = (NOW - timedelta(hours=72)).isoformat()
        self.assertEqual(self.invoke(apply=True)['status'], 'unchanged')
        self.api.nodes[0]['createdAt'] = (NOW - timedelta(hours=73)).isoformat()
        self.api.is_draft = True
        self.api.current_labels.append({'name': LABEL})
        self.assertEqual(self.invoke(apply=True)['status'], 'manual-removal-review')
        self.assertEqual(self.api.writes, 0)

    def test_ambiguous_history_and_lifecycle_transition_fail_closed(self):
        self.api.nodes.clear()
        with self.assertRaises(ValueError):
            observation(self.api, 5)
        self.setUp()
        self.api.nodes.append({'__typename': 'ReadyForReviewEvent', 'id': 'ready',
                               'createdAt': (NOW - timedelta(hours=5)).isoformat()})
        with self.assertRaises(ValueError):
            observation(self.api, 5)

    def test_latest_removal_or_equal_timestamps_cannot_set_a_deadline(self):
        self.api.nodes.append({'__typename': 'ReviewRequestRemovedEvent', 'id': 'removed',
                               'createdAt': (NOW - timedelta(hours=5)).isoformat(),
                               'requestedReviewer': {'__typename': 'User', 'id': 'user-1'}})
        with self.assertRaises(ValueError):
            observation(self.api, 5)
        self.api.nodes[1]['createdAt'] = self.api.nodes[0]['createdAt']
        with self.assertRaises(ValueError):
            observation(self.api, 5)

    def test_paginated_history_and_incomplete_or_repeated_cursor(self):
        original = self.api.timeline
        def pages(number, cursor):
            response = original(number, cursor)
            conn = response['data']['repository']['pullRequest']['timelineItems']
            if cursor is None:
                conn['nodes'] = []
                conn['pageInfo'] = {'hasNextPage': True, 'endCursor': 'cursor-1'}
            return response
        self.api.timeline = pages
        self.assertEqual(len(observation(self.api, 5)['starts']), 1)
        def repeated(number, cursor):
            response = pages(number, cursor)
            conn = response['data']['repository']['pullRequest']['timelineItems']
            conn['nodes'] = []
            conn['pageInfo'] = {'hasNextPage': True, 'endCursor': 'cursor-1'}
            return response
        self.api.timeline = repeated
        with self.assertRaises(ValueError):
            observation(self.api, 5)

    def test_missing_owner_metadata_or_write_audit_fails_before_write(self):
        self.policy['status'] = 'active'
        registry = copy.deepcopy(REGISTRY)
        registry['labels'][0]['automationOwner'] = 'other'
        with self.assertRaises(ValueError):
            self.invoke(apply=True, registry=registry)
        self.api.overdue_definition = lambda: {'name': LABEL, 'color': '000000', 'description': 'deadline'}
        with self.assertRaises(ValueError):
            self.invoke(apply=True)
        self.api = FakeGitHub()
        def no_audit(_):
            raise OSError('receipt unavailable')
        with self.assertRaises(OSError):
            self.invoke(apply=True, emit=no_audit)
        self.assertEqual(self.api.writes, 0)

    def test_evidence_drift_and_uncertain_write_do_not_retry(self):
        self.policy['status'] = 'active'
        calls = 0
        original = self.api.timeline
        def drift(number, cursor):
            nonlocal calls
            calls += 1
            if calls == 2:
                self.api.nodes[0]['createdAt'] = (NOW - timedelta(hours=74)).isoformat()
            return original(number, cursor)
        self.api.timeline = drift
        with self.assertRaises(ValueError):
            self.invoke(apply=True)
        self.assertEqual(self.api.writes, 0)
        self.api = FakeGitHub()
        self.api.fail = True
        with self.assertRaises(RuntimeError):
            self.invoke(apply=True)
        self.assertEqual(self.api.writes, 1)
        self.assertEqual(self.events[-1]['event'], 'write-outcome-uncertain')

    def test_untrusted_revision_blocks_before_receipt_or_write(self):
        self.policy['status'] = 'active'
        def revision_changed():
            raise ValueError('main moved')
        with self.assertRaises(ValueError):
            self.invoke(apply=True, revision=revision_changed)
        self.assertFalse(self.events)
        self.assertEqual(self.api.writes, 0)

    def test_change_during_receipt_persistence_stops_before_write(self):
        self.policy['status'] = 'active'
        def persist_and_change(entry):
            self.events.append(entry)
            if entry['event'] == 'before-write':
                self.api.current_labels.append({'name': 'new-human-label'})
        self.assertEqual(self.invoke(apply=True, emit=persist_and_change)['status'], 'skipped-drift')
        self.assertEqual(self.events[-1]['event'], 'write-aborted-drift')
        self.assertEqual(self.api.writes, 0)

    def test_replaced_native_request_edge_after_receipt_stops_before_write(self):
        self.policy["status"] = "active"

        def replace_after_intent(entry):
            self.events.append(entry)
            if entry['event'] == 'before-write':
                self.api.current_requests[0]['id'] = 'replacement-edge'

        self.assertEqual(self.invoke(apply=True, emit=replace_after_intent)['status'], 'skipped-drift')
        self.assertEqual(self.events[-1]['event'], 'write-aborted-drift')
        self.assertEqual(self.api.writes, 0)

    def test_duplicate_reviewer_edges_cannot_share_one_start(self):
        duplicate = {**self.api.current_requests[0], 'id': 'second-edge'}
        self.api.current_requests.append(duplicate)
        with self.assertRaisesRegex(ValueError, 'multiple current edges'):
            observation(self.api, 5)

    def test_new_head_after_receipt_stops_before_write(self):
        self.policy['status'] = 'active'

        def persist_and_push(entry):
            self.events.append(entry)
            if entry['event'] == 'before-write':
                self.api.head = 'b' * 40

        self.assertEqual(self.invoke(apply=True, emit=persist_and_push)['status'], 'skipped-drift')
        self.assertEqual(self.events[0]['head'], HEAD)
        self.assertEqual(self.events[-1]['event'], 'write-aborted-drift')
        self.assertEqual(self.api.writes, 0)

    def test_label_metadata_change_during_receipt_stops_before_write(self):
        self.policy['status'] = 'active'
        definition = {'name': LABEL, 'color': 'D93F0B', 'description': 'deadline'}
        self.api.overdue_definition = lambda: definition
        def persist_and_change(entry):
            self.events.append(entry)
            if entry['event'] == 'before-write':
                definition['description'] = 'changed'
        self.assertEqual(self.invoke(apply=True, emit=persist_and_change)['status'], 'skipped-drift')
        self.assertEqual(self.api.writes, 0)

    def test_revision_change_during_final_metadata_read_stops_before_write(self):
        self.policy['status'] = 'active'
        changed = False
        calls = 0
        original = self.api.overdue_definition
        def definition():
            nonlocal changed, calls
            calls += 1
            if calls == 2:
                changed = True
            return original()
        def verify():
            if changed:
                raise ValueError('main moved during final observation')
        self.api.overdue_definition = definition
        with self.assertRaises(ValueError):
            self.invoke(apply=True, revision=verify)
        self.assertEqual(calls, 2)
        self.assertEqual(self.events[-1]['event'], 'write-aborted-precondition')
        self.assertEqual(self.api.writes, 0)

    def test_receipt_cannot_mutate_caller_policy_or_label_baseline(self):
        self.policy['status'] = 'active'
        registry = copy.deepcopy(REGISTRY)
        def mutating_receipt(entry):
            self.events.append(entry)
            if entry['event'] == 'before-write':
                entry['beforeLabels'].append('forged')
                registry['labels'][0]['automationOwner'] = 'other'
                self.policy['status'] = 'proposed'
        result = self.invoke(apply=True, registry=registry, emit=mutating_receipt)
        self.assertEqual(result['status'], 'write-accepted-and-observed')
        self.assertEqual(result['beforeLabels'], ['manual'])
        self.assertEqual(self.api.writes, 1)

    def test_incomplete_graphql_and_low_rate_budget_fail_closed(self):
        self.api.timeline = lambda number, cursor: {'errors': [{'message': 'partial'}]}
        with self.assertRaises(ValueError):
            observation(self.api, 5)
        self.api = FakeGitHub()
        original = self.api.timeline
        def low_rate(number, cursor):
            value = original(number, cursor)
            value['data']['rateLimit']['remaining'] = 19
            return value
        self.api.timeline = low_rate
        with self.assertRaises(ValueError):
            observation(self.api, 5)


if __name__ == '__main__':
    unittest.main()
