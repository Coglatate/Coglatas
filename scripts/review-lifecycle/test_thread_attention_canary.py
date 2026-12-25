import json
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from thread_attention_canary import GitHub, LABEL, REPO, REPO_ID, names, run, snapshot

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))


def approved_registry():
    registry = deepcopy(REGISTRY)
    registry['status'] = 'active'
    for entry in registry['labels']:
        if entry['name'] == LABEL:
            entry['lifecycle'] = 'active'
            entry['automationOwner'] = 'review-thread-attention'
    return registry


class FakeGitHub:
    def __init__(self):
        self.nodes = [{'id': 'human-thread', 'isResolved': False}, {'id': 'bot-thread', 'isResolved': False}]
        self.current = [{'name': 'manual'}]
        self.count = 0
        self.writes = 0
        self.change_after_first = False
        self.fail_write = False

    def threads(self, number, cursor):
        self.count += 1
        nodes = deepcopy(self.nodes)
        if self.change_after_first and self.count > 1:
            nodes[0]['isResolved'] = True
        return {'data': {'rateLimit': {'remaining': 500}, 'repository': {'databaseId': REPO_ID,
                'nameWithOwner': REPO, 'pullRequest': {'id': 'PR_node', 'number': number, 'state': 'OPEN',
                'headRefOid': 'abc', 'updatedAt': '2026-12-24T12:00:00Z', 'reviewThreads': {
                    'totalCount': len(nodes), 'nodes': nodes,
                    'pageInfo': {'hasNextPage': False, 'endCursor': None}}}}}}

    def labels(self, number):
        return deepcopy(self.current)

    def definition(self):
        entry = next(entry for entry in REGISTRY['labels'] if entry['name'] == LABEL)
        color = REGISTRY['namespacePolicies'][entry['namespace']]['color']
        return {'name': LABEL, 'color': color, 'description': entry['description']}

    def add(self, number):
        self.writes += 1
        if self.fail_write:
            raise RuntimeError('unknown outcome')
        self.current.append({'name': LABEL})

    def remove_label(self, number, label):
        self.writes += 1
        if self.fail_write:
            raise RuntimeError('unknown outcome')
        self.current = [item for item in self.current if item['name'] != label]

    def assert_current_revision(self):
        pass


class ThreadCanaryTests(unittest.TestCase):
    def setUp(self):
        self.api = FakeGitHub()
        self.receipts = []

    def execute(self, apply=True, registry=None):
        return run(self.api, 5, registry or approved_registry(), apply, self.receipts.append)

    def test_human_and_bot_threads_receive_attention_without_other_label_changes(self):
        result = self.execute()
        self.assertEqual(result['unresolvedThreads'], 2)
        self.assertEqual(result['status'], 'write-accepted-and-observed')
        self.assertEqual(set(result['afterLabels']), {'manual', LABEL})
        self.assertEqual(self.receipts[0]['event'], 'before-write')
        self.assertEqual(self.execute()['status'], 'unchanged')
        self.assertEqual(self.api.writes, 1)

    def test_unapproved_registry_never_writes(self):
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

    def test_dry_run_and_resolved_state_do_not_remove_manual_labels(self):
        self.assertEqual(self.execute(apply=False)['status'], 'planned')
        self.api.nodes = []
        self.api.current.append({'name': LABEL})
        self.assertEqual(self.execute()['status'], 'manual-removal-review')
        self.assertEqual(self.api.writes, 0)

    def test_exclusive_removal_requires_approved_policy_and_complete_resolved_threads(self):
        self.api.nodes = [{'id': 'human', 'isResolved': True}, {'id': 'bot', 'isResolved': True}]
        self.api.current.append({'name': LABEL})
        registry = approved_registry()
        entry = next(e for e in registry['labels'] if e['name'] == LABEL)
        entry['removalPolicy'] = 'exclusive-automation'
        self.assertEqual(self.execute(apply=False, registry=registry)['status'], 'manual-removal-review')
        result = self.execute(registry=registry)
        self.assertEqual(result['status'], 'removal-accepted-and-observed')
        self.assertEqual(set(result['afterLabels']), {'manual'})
        self.assertEqual(self.receipts[0]['intendedRemovals'], [LABEL])
        self.assertEqual(self.execute(registry=registry)['status'], 'unchanged')
        self.assertEqual(self.api.writes, 1)

    def test_removal_fails_closed_on_drift_and_uncertain_write(self):
        self.api.nodes = [{'id': 'human', 'isResolved': True}]
        self.api.current.append({'name': LABEL})
        registry = approved_registry()
        next(e for e in registry['labels'] if e['name'] == LABEL)['removalPolicy'] = 'exclusive-automation'
        original = self.api.threads
        def unresolved_on_recheck(number, cursor):
            data = original(number, cursor)
            if self.api.count > 1:
                data['data']['repository']['pullRequest']['reviewThreads']['nodes'][0]['isResolved'] = False
            return data
        self.api.threads = unresolved_on_recheck
        with self.assertRaises(ValueError):
            self.execute(registry=registry)
        self.assertEqual(self.api.writes, 0)
        self.api = FakeGitHub()
        self.api.nodes = []
        self.api.current.append({'name': LABEL})
        self.api.fail_write = True
        with self.assertRaises(RuntimeError):
            self.execute(registry=registry)
        self.assertEqual(self.api.writes, 1)
        self.assertEqual(self.receipts[-1]['event'], 'write-outcome-uncertain')

    def test_receipt_time_drift_stops_before_removal(self):
        for drift in ('thread', 'labels', 'metadata', 'revision'):
            with self.subTest(drift=drift):
                api = FakeGitHub()
                api.nodes = []
                api.current.append({'name': LABEL})
                definition = api.definition()
                api.definition = lambda: deepcopy(definition)
                registry = approved_registry()
                next(e for e in registry['labels'] if e['name'] == LABEL)['removalPolicy'] = 'exclusive-automation'
                def emit(receipt):
                    if receipt['event'] != 'before-write':
                        return
                    if drift == 'thread':
                        api.nodes.append({'id': 'new', 'isResolved': False})
                    elif drift == 'labels':
                        api.current.append({'name': 'new-manual'})
                    elif drift == 'metadata':
                        definition['color'] = '000000'
                    else:
                        def changed_revision():
                            raise ValueError('main moved')
                        api.assert_current_revision = changed_revision
                with self.assertRaises(ValueError):
                    run(api, 5, registry, True, emit)
                self.assertEqual(api.writes, 0)

    def test_receipt_cannot_mutate_bound_removal_evidence(self):
        api = FakeGitHub()
        api.nodes = []
        api.current.append({'name': LABEL})
        registry = approved_registry()
        next(e for e in registry['labels'] if e['name'] == LABEL)['removalPolicy'] = 'exclusive-automation'
        def emit(receipt):
            if receipt['event'] == 'before-write':
                receipt['beforeLabels'].append('forged')
                registry['status'] = 'disabled'
        result = run(api, 5, registry, True, emit)
        self.assertEqual(result['status'], 'removal-accepted-and-observed')
        self.assertNotIn('forged', result['beforeLabels'])
        self.assertEqual(api.writes, 1)

    def test_removal_requires_protected_policy_and_matching_live_metadata(self):
        self.api.nodes = []
        self.api.current.append({'name': LABEL})
        registry = approved_registry()
        next(e for e in registry['labels'] if e['name'] == LABEL)['removalPolicy'] = 'exclusive-automation'
        registry['namespacePolicies']['review-attention']['manualAssignable'] = True
        with self.assertRaises(ValueError):
            self.execute(registry=registry)
        registry['namespacePolicies']['review-attention']['manualAssignable'] = False
        self.api.definition = lambda: {'name': LABEL, 'color': '000000', 'description': ''}
        with self.assertRaises(ValueError):
            self.execute(registry=registry)
        self.assertEqual(self.api.writes, 0)

    def test_revision_change_stops_removal_before_write(self):
        self.api.nodes = []
        self.api.current.append({'name': LABEL})
        registry = approved_registry()
        next(e for e in registry['labels'] if e['name'] == LABEL)['removalPolicy'] = 'exclusive-automation'
        def revision_changed():
            raise ValueError('main moved')
        self.api.assert_current_revision = revision_changed
        with self.assertRaises(ValueError):
            self.execute(registry=registry)
        self.assertEqual(self.api.writes, 0)

    def test_revision_check_requires_matching_local_and_current_main(self):
        api = GitHub()
        expected = 'a' * 40
        with patch.dict('os.environ', {'GITHUB_SHA': expected}), \
             patch('thread_attention_canary.subprocess.run') as local, \
             patch.object(api, 'request', return_value={'sha': expected}) as remote:
            local.return_value.stdout = expected + '\n'
            api.assert_current_revision()
            remote.return_value = {'sha': 'b' * 40}
            with self.assertRaises(ValueError):
                api.assert_current_revision()

    def test_remove_endpoint_accepts_empty_success_without_retry(self):
        with patch('thread_attention_canary.subprocess.run') as call:
            call.return_value.returncode = 0
            call.return_value.stdout = ''
            GitHub().remove_label(5, LABEL)
        self.assertEqual(call.call_count, 1)
        self.assertIn('--method', call.call_args.args[0])
        self.assertIn('DELETE', call.call_args.args[0])

    def test_removal_requires_receipt_and_reports_post_write_race(self):
        self.api.nodes = []
        self.api.current.append({'name': LABEL})
        registry = approved_registry()
        next(e for e in registry['labels'] if e['name'] == LABEL)['removalPolicy'] = 'exclusive-automation'
        def broken_receipt(_):
            raise OSError('receipt unavailable')
        with self.assertRaises(OSError):
            run(self.api, 5, registry, True, broken_receipt)
        self.assertEqual(self.api.writes, 0)
        original_remove = self.api.remove_label
        def concurrent_change(number, label):
            original_remove(number, label)
            self.api.current.append({'name': 'other-manual'})
        self.api.remove_label = concurrent_change
        with self.assertRaises(RuntimeError):
            self.execute(registry=registry)
        self.assertEqual(self.receipts[-1]['event'], 'postcondition-drift')
        self.assertIn('other-manual', names(self.api.current))

    def test_thread_drift_stops_before_write(self):
        self.api.change_after_first = True
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.api.writes, 0)

    def test_partial_graphql_or_count_mismatch_fails_closed(self):
        original = self.api.threads
        self.api.threads = lambda n, c: {**original(n, c), 'errors': [{'message': 'partial'}]}
        with self.assertRaises(ValueError):
            self.execute()
        self.api = FakeGitHub()
        original = self.api.threads
        def mismatch(n, c):
            result = original(n, c)
            result['data']['repository']['pullRequest']['reviewThreads']['totalCount'] = 99
            return result
        self.api.threads = mismatch
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.api.writes, 0)

    def test_uncertain_write_is_not_retried(self):
        self.api.fail_write = True
        with self.assertRaises(RuntimeError):
            self.execute()
        self.assertEqual(self.api.writes, 1)
        self.assertEqual(self.receipts[-1]['event'], 'write-outcome-uncertain')
        self.assertEqual(self.receipts[-1]['phase'], 'post')

    def test_post_write_race_is_reported_without_removal(self):
        def add_with_race(number):
            self.api.writes += 1
            self.api.current.extend([{'name': LABEL}, {'name': 'new-manual'}])
        self.api.add = add_with_race
        with self.assertRaises(RuntimeError):
            self.execute()
        self.assertEqual(self.receipts[-1]['event'], 'postcondition-drift')
        self.assertIn('new-manual', names(self.api.current))
        self.assertIn(LABEL, names(self.api.current))

    def test_low_rate_budget_and_closed_pr_fail_before_write(self):
        original = self.api.threads
        def low_budget(number, cursor):
            response = original(number, cursor)
            response['data']['rateLimit']['remaining'] = 0
            return response
        self.api.threads = low_budget
        with self.assertRaises(ValueError):
            self.execute()
        self.api = FakeGitHub()
        original = self.api.threads
        def closed(number, cursor):
            response = original(number, cursor)
            response['data']['repository']['pullRequest']['state'] = 'CLOSED'
            return response
        self.api.threads = closed
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.api.writes, 0)

    def test_paginates_all_threads_and_rejects_repeated_cursor(self):
        original = self.api.threads
        def paginated(number, cursor):
            result = original(number, cursor)
            connection = result['data']['repository']['pullRequest']['reviewThreads']
            connection['totalCount'] = 2
            connection['nodes'] = [self.api.nodes[0] if cursor is None else self.api.nodes[1]]
            connection['pageInfo'] = {'hasNextPage': cursor is None, 'endCursor': 'cursor-1'}
            return result
        self.api.threads = paginated
        self.assertEqual(len(snapshot(self.api, 5)['threads']), 2)
        def repeated(number, cursor):
            result = paginated(number, cursor)
            result['data']['repository']['pullRequest']['reviewThreads']['pageInfo']['hasNextPage'] = True
            return result
        self.api.threads = repeated
        with self.assertRaises(ValueError):
            snapshot(self.api, 5)

    def test_case_variant_or_duplicate_labels_fail(self):
        self.api.current.append({'name': LABEL.upper()})
        with self.assertRaises(ValueError):
            self.execute()
        with self.assertRaises(ValueError):
            names([{'name': 'manual'}, {'name': 'MANUAL'}])


if __name__ == '__main__':
    unittest.main()

