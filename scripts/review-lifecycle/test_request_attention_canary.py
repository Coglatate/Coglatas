import json
import unittest
from copy import deepcopy
from pathlib import Path

from request_attention_canary import LABEL, REPO, REPO_ID, run, snapshot

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))


def approved_registry():
    result = deepcopy(REGISTRY)
    result['status'] = 'active'
    for entry in result['labels']:
        if entry['name'] == LABEL:
            entry['lifecycle'] = 'active'
            entry['automationOwner'] = 'review-request-attention'
    return result


class FakeGitHub:
    def __init__(self):
        self.nodes = [{'id': 'r1', 'requestedReviewer': {'__typename': 'User', 'id': 'user-1'}},
                      {'id': 'r2', 'requestedReviewer': {'__typename': 'Team', 'id': 'team-1'}}]
        self.current = [{'name': 'manual'}]
        self.calls, self.writes = 0, 0
        self.drift = False
        self.fail = False

    def requests(self, number, cursor):
        self.calls += 1
        nodes = deepcopy(self.nodes)
        if self.drift and self.calls > 1:
            nodes.pop()
        return {'data': {'rateLimit': {'remaining': 500}, 'repository': {'databaseId': REPO_ID,
                'nameWithOwner': REPO, 'pullRequest': {'id': 'PR_node', 'number': number, 'state': 'OPEN',
                'headRefOid': 'abc', 'updatedAt': '2026-12-24T12:00:00Z', 'reviewRequests': {
                    'totalCount': len(nodes), 'nodes': nodes,
                    'pageInfo': {'hasNextPage': False, 'endCursor': None}}}}}}

    def labels(self, number):
        return deepcopy(self.current)

    def request_definition(self):
        entry = next(entry for entry in REGISTRY['labels'] if entry['name'] == LABEL)
        color = REGISTRY['namespacePolicies'][entry['namespace']]['color']
        return {'name': LABEL, 'color': color, 'description': entry['description']}

    def add_request_attention(self, number):
        self.writes += 1
        if self.fail:
            raise RuntimeError('uncertain')
        self.current.append({'name': LABEL})

    def remove_label(self, number, label):
        self.writes += 1
        if self.fail:
            raise RuntimeError('uncertain')
        self.current = [item for item in self.current if item['name'] != label]

    def assert_current_revision(self):
        pass


class RequestCanaryTests(unittest.TestCase):
    def setUp(self):
        self.api, self.receipts = FakeGitHub(), []

    def execute(self, apply=True, registry=None):
        return run(self.api, 5, registry or approved_registry(), apply, self.receipts.append)

    def test_user_and_team_requests_preserve_manual_labels_and_are_idempotent(self):
        result = self.execute()
        self.assertEqual(result['requests'], 2)
        self.assertEqual(result['status'], 'write-accepted-and-observed')
        self.assertEqual(set(result['afterLabels']), {'manual', LABEL})
        self.assertEqual(self.execute()['status'], 'unchanged')
        self.assertEqual(self.api.writes, 1)

    def test_planning_never_writes_and_unapproved_apply_fails(self):
        self.assertEqual(self.execute(apply=False)['status'], 'planned')
        unapproved = deepcopy(REGISTRY)
        entry = next(entry for entry in unapproved['labels'] if entry['name'] == LABEL)
        entry['lifecycle'] = 'proposed'
        entry.pop('automationOwner', None)
        with self.assertRaises(ValueError):
            self.execute(registry=unapproved)
        self.assertEqual(self.api.writes, 0)

    def test_protected_namespace_is_never_written(self):
        registry = approved_registry()
        registry['namespacePolicies']['review-attention']['protected'] = True
        with self.assertRaises(ValueError):
            self.execute(registry=registry)
        self.assertEqual(self.api.writes, 0)

    def test_no_request_does_not_remove_existing_label(self):
        self.api.nodes = []
        self.api.current.append({'name': LABEL})
        self.assertEqual(self.execute()['status'], 'manual-removal-review')
        self.assertEqual(self.api.writes, 0)

    def test_exclusive_removal_only_after_fresh_empty_request_evidence(self):
        self.api.nodes = []
        self.api.current.append({'name': LABEL})
        registry = approved_registry()
        next(e for e in registry['labels'] if e['name'] == LABEL)['removalPolicy'] = 'exclusive-automation'
        result = self.execute(registry=registry)
        self.assertEqual(result['status'], 'removal-accepted-and-observed')
        self.assertEqual(set(result['afterLabels']), {'manual'})
        self.assertEqual(self.receipts[0]['intendedRemovals'], [LABEL])
        self.assertEqual(self.api.writes, 1)

    def test_new_request_during_removal_revalidation_stops_before_delete(self):
        self.api.nodes = []
        self.api.current.append({'name': LABEL})
        registry = approved_registry()
        next(e for e in registry['labels'] if e['name'] == LABEL)['removalPolicy'] = 'exclusive-automation'
        original = self.api.requests
        def new_request(number, cursor):
            if self.api.calls:
                self.api.nodes.append({'id': 'new', 'requestedReviewer': {'__typename': 'Team', 'id': 'team'}})
            return original(number, cursor)
        self.api.requests = new_request
        with self.assertRaises(ValueError):
            self.execute(registry=registry)
        self.assertEqual(self.api.writes, 0)

    def test_request_arriving_during_receipt_stops_before_delete(self):
        self.api.nodes = []
        self.api.current.append({'name': LABEL})
        registry = approved_registry()
        next(e for e in registry['labels'] if e['name'] == LABEL)['removalPolicy'] = 'exclusive-automation'
        def emit(receipt):
            if receipt['event'] == 'before-write':
                self.api.nodes.append({'id': 'new', 'requestedReviewer': {'__typename': 'Team', 'id': 'team'}})
        with self.assertRaises(ValueError):
            run(self.api, 5, registry, True, emit)
        self.assertEqual(self.api.writes, 0)

    def test_request_drift_and_unknown_reviewer_fail_closed(self):
        self.api.drift = True
        with self.assertRaises(ValueError):
            self.execute()
        self.api = FakeGitHub()
        self.api.nodes[0]['requestedReviewer'] = None
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.api.writes, 0)

    def test_same_request_id_with_changed_reviewer_is_detected(self):
        original = self.api.requests
        def changed(number, cursor):
            result = original(number, cursor)
            if self.api.calls > 1:
                result['data']['repository']['pullRequest']['reviewRequests']['nodes'][0]['requestedReviewer']['id'] = 'other-user'
            return result
        self.api.requests = changed
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.api.writes, 0)

    def test_partial_response_and_count_mismatch_are_rejected(self):
        original = self.api.requests
        self.api.requests = lambda number, cursor: {**original(number, cursor), 'errors': [{'message': 'partial'}]}
        with self.assertRaises(ValueError):
            self.execute()
        self.api = FakeGitHub()
        original = self.api.requests
        def mismatch(number, cursor):
            data = original(number, cursor)
            data['data']['repository']['pullRequest']['reviewRequests']['totalCount'] = 99
            return data
        self.api.requests = mismatch
        with self.assertRaises(ValueError):
            self.execute()

    def test_uncertain_write_stops_without_retry(self):
        self.api.fail = True
        with self.assertRaises(RuntimeError):
            self.execute()
        self.assertEqual(self.api.writes, 1)
        self.assertEqual(self.receipts[-1]['event'], 'write-outcome-uncertain')
        self.assertEqual(self.receipts[-1]['phase'], 'post')

    def test_post_write_concurrent_manual_label_is_preserved_and_reported(self):
        def race(number):
            self.api.writes += 1
            self.api.current.extend([{'name': LABEL}, {'name': 'new-manual'}])
        self.api.add_request_attention = race
        with self.assertRaises(RuntimeError):
            self.execute()
        self.assertEqual(self.receipts[-1]['event'], 'postcondition-drift')
        self.assertIn('new-manual', [label['name'] for label in self.api.current])

    def test_low_rate_budget_fails_before_write(self):
        original = self.api.requests
        def low(number, cursor):
            data = original(number, cursor)
            data['data']['rateLimit']['remaining'] = 0
            return data
        self.api.requests = low
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.api.writes, 0)

    def test_pagination_and_repeated_cursor(self):
        original = self.api.requests
        def paginated(number, cursor):
            data = original(number, cursor)
            conn = data['data']['repository']['pullRequest']['reviewRequests']
            conn['nodes'] = [self.api.nodes[0] if cursor is None else self.api.nodes[1]]
            conn['pageInfo'] = {'hasNextPage': cursor is None, 'endCursor': 'next'}
            return data
        self.api.requests = paginated
        self.assertEqual(len(snapshot(self.api, 5)['requests']), 2)
        def repeated(number, cursor):
            data = paginated(number, cursor)
            data['data']['repository']['pullRequest']['reviewRequests']['pageInfo']['hasNextPage'] = True
            return data
        self.api.requests = repeated
        with self.assertRaises(ValueError):
            snapshot(self.api, 5)


if __name__ == '__main__':
    unittest.main()

