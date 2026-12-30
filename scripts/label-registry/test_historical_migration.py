import unittest
from copy import deepcopy

from historical_migration import (
    ACTIVE_ENHANCEMENT_MODE, ALLOWED, CLOSED_DUPLICATE_MODE, CLOSED_JAVASCRIPT_MODE, DUPLICATE,
    active_item_matches, build_plan, duplicate_matches, duplicate_snapshot, javascript_matches, policy,
    verify_plan,
)
from issue_migration import execute, resume_cursor
from preflight_item import prestate
from provision_minimum import REPOSITORY, REPOSITORY_ID, fingerprint
from test_issue_migration import DISPOSITIONS, REGISTRY, FakeGitHub, receipt


def registry():
    result = deepcopy(REGISTRY)
    for entry in result['labels']:
        if entry['name'] in ALLOWED:
            entry['lifecycle'] = 'active'
    return result


def closed(number, kind='issue'):
    result = {'number': number, 'node_id': f'I_{number}', 'state': 'closed',
              'updated_at': '2026-12-24T12:00:00Z', 'labels': [{'name': 'enhancement'}, {'name': 'manual'}]}
    if kind == 'pull-request':
        result['pull_request'] = {}
    return result


def proposal(reg, items, kind='issue'):
    result = {'mode': 'proposal-only', 'executable': False,
              'capture': {'repository': REPOSITORY, 'repositoryId': REPOSITORY_ID, 'issuesAndPullRequests': len(items)},
              'inputDigests': {'registrySha256': fingerprint(reg), 'dispositionsSha256': fingerprint(DISPOSITIONS)},
              'itemProposal': {'itemsProcessed': len(items), 'items': [
                  {'number': row['number'], 'kind': kind, 'state': row['state'], 'preState': prestate(row),
                   'addCandidates': [{'name': 'type: enhancement', 'evidenceLegacyLabels': ['enhancement']}],
                   'investigationReasons': ['manual-review'], 'cardinalityConflicts': []} for row in items]}}
    result['proposalSha256'] = fingerprint(result)
    return result


class HistoricalAPI(FakeGitHub):
    def __init__(self, items, reg):
        super().__init__(items)
        self.registry = reg

    def labels(self):
        return [{'name': entry['name'], 'color': self.registry['namespacePolicies']['type']['color'],
                 'description': entry['description']} for entry in self.registry['labels'] if entry['name'] in ALLOWED]


class HistoricalMigrationTests(unittest.TestCase):
    def setUp(self):
        self.registry = registry()
        self.items = [closed(1), closed(2)]
        self.report = proposal(self.registry, self.items)
        self.choices = [{'number': n, 'add': ['type: enhancement']} for n in (1, 2)]
        self.plan = build_plan(self.report, self.choices, self.registry, DISPOSITIONS, 'issue')
        self.api = HistoricalAPI(self.items, self.registry)
        self.events = []

    def run_batch(self, after=0, maximum=10, emitter=None):
        return execute(self.plan, self.registry, DISPOSITIONS, self.api, self.plan['planSha256'], after, maximum,
                       emitter or self.events.append, verifier=verify_plan, allowed_labels={'type: enhancement'},
                       kind='issue', state='closed')

    def test_closed_additions_preserve_legacy_and_resume(self):
        first = self.run_batch(maximum=1)
        self.assertEqual(first['status'], 'partial')
        cursor = resume_cursor(receipt(self.events), self.plan, self.plan['planSha256'])
        self.assertEqual(self.run_batch(after=cursor)['status'], 'complete')
        self.assertEqual(self.api.writes, [1, 2])
        self.assertEqual({label['name'] for label in self.api.items[1]['labels']},
                         {'enhancement', 'manual', 'type: enhancement'})

    def test_proposed_definition_cannot_be_applied(self):
        proposed = deepcopy(self.registry)
        for entry in proposed['labels']:
            if entry['name'] == 'type: enhancement':
                entry['lifecycle'] = 'proposed'
        with self.assertRaises(ValueError):
            policy(proposed, {'type: enhancement'}, 'issue')
        with self.assertRaises(ValueError):
            verify_plan(self.plan, proposed, DISPOSITIONS, self.plan['planSha256'])
        self.assertEqual(self.api.writes, [])

    def test_no_pending_review_status_or_unsupported_evidence(self):
        bad = [{'number': 1, 'add': ['review: required']}]
        with self.assertRaises(ValueError):
            build_plan(self.report, bad, self.registry, DISPOSITIONS, 'issue')
        bad = deepcopy(self.report)
        bad['itemProposal']['items'][0]['addCandidates'][0]['evidenceLegacyLabels'] = ['dependencies']
        bad['proposalSha256'] = fingerprint({k: v for k, v in bad.items() if k != 'proposalSha256'})
        with self.assertRaises(ValueError):
            build_plan(bad, self.choices, self.registry, DISPOSITIONS, 'issue')

    def test_open_or_reopened_item_never_gets_historical_write(self):
        self.api.items[1]['state'] = 'open'
        self.assertEqual(self.run_batch()['skipped'], 1)
        self.assertEqual(self.api.writes, [2])
        self.items[0]['state'] = 'open'
        with self.assertRaises(ValueError):
            build_plan(proposal(self.registry, self.items), self.choices, self.registry, DISPOSITIONS, 'issue')

    def test_reopened_during_intent_prevents_historical_write(self):
        def emit(entry):
            self.events.append(entry)
            if entry['event'] == 'write-started':
                self.api.items[1]['state'] = 'open'
        self.assertEqual(self.run_batch(emitter=emit)['status'], 'interrupted')
        self.assertEqual(self.api.writes, [])
        self.assertEqual(self.events[-1]['event'], 'write-not-attempted')

    def test_existing_manual_type_or_conflict_blocks_selection(self):
        self.items[0]['labels'].append({'name': 'type: bug'})
        with self.assertRaises(ValueError):
            build_plan(proposal(self.registry, self.items), self.choices, self.registry, DISPOSITIONS, 'issue')
        bad = deepcopy(self.report)
        bad['itemProposal']['items'][0]['cardinalityConflicts'] = [{'namespace': 'type'}]
        bad['proposalSha256'] = fingerprint({k: v for k, v in bad.items() if k != 'proposalSha256'})
        with self.assertRaises(ValueError):
            build_plan(bad, self.choices, self.registry, DISPOSITIONS, 'issue')

    def test_manual_type_namespace_variants_block_plan_and_execution(self):
        for label in ('type : bug', ' Type: bug ', 'TYPE\t: bug'):
            with self.subTest(label=label):
                candidate = closed(3)
                candidate['labels'].append({'name': label})
                report = proposal(self.registry, [candidate])
                with self.assertRaises(ValueError):
                    build_plan(report, [{'number': 3, 'add': ['type: enhancement']}],
                               self.registry, DISPOSITIONS, 'issue')
                forged = deepcopy(self.plan)
                forged['items'] = forged['items'][:1]
                forged['items'][0]['number'] = 3
                forged['items'][0]['preState'] = prestate(candidate)
                forged['planSha256'] = fingerprint({k: v for k, v in forged.items() if k != 'planSha256'})
                api = HistoricalAPI([candidate], self.registry)
                with self.assertRaises(ValueError):
                    execute(forged, self.registry, DISPOSITIONS, api, forged['planSha256'], 0, 1,
                            self.events.append, verifier=verify_plan, allowed_labels={'type: enhancement'},
                            kind='issue', state='closed')
                self.assertEqual(api.writes, [])

    def test_wrong_approval_and_write_ahead_failure_prevent_writes(self):
        with self.assertRaises(ValueError):
            verify_plan(self.plan, self.registry, DISPOSITIONS, '0' * 64)
        def fail_on_intent(entry):
            if entry['event'] == 'write-started':
                raise OSError('receipt unavailable')
        with self.assertRaises(OSError):
            self.run_batch(emitter=fail_on_intent)
        self.assertEqual(self.api.writes, [])

    def test_closed_pull_requests_have_separate_kind_and_no_review_inference(self):
        items = [closed(4, 'pull-request')]
        plan = build_plan(proposal(self.registry, items, 'pull-request'),
                          [{'number': 4, 'add': ['type: enhancement']}], self.registry, DISPOSITIONS, 'pull-request')
        api = HistoricalAPI(items, self.registry)
        result = execute(plan, self.registry, DISPOSITIONS, api, plan['planSha256'], 0, 1, lambda _: None,
                         verifier=verify_plan, allowed_labels={'type: enhancement'}, kind='pull-request', state='closed')
        self.assertEqual(result['status'], 'complete')
        self.assertEqual(api.writes, [4])

    def test_post_write_drift_stops_following_items(self):
        self.api.fail_write = True
        self.assertEqual(self.run_batch()['status'], 'interrupted')
        self.assertEqual(self.api.writes, [1])
        self.assertEqual(self.events[-1]['event'], 'write-outcome-uncertain')

    def test_open_enhancement_preserves_manual_and_control_labels(self):
        item = closed(1)
        item['state'] = 'open'
        item['type'] = None
        item['labels'].append({'name': 'ci'})
        plan = build_plan(proposal(self.registry, [item]), self.choices[:1], self.registry,
                          DISPOSITIONS, 'issue', active_enhancement=True)
        self.assertEqual(plan['mode'], ACTIVE_ENHANCEMENT_MODE)
        for concurrent_change in (False, True):
            with self.subTest(concurrent_change=concurrent_change):
                api = HistoricalAPI([item], self.registry)

                def emit(entry):
                    if concurrent_change and entry['event'] == 'write-started':
                        api.items[1]['labels'].append({'name': 'type : bug'})

                result = execute(plan, self.registry, DISPOSITIONS, api, plan['planSha256'], 0, 1,
                                 emit, verifier=verify_plan, allowed_labels={'type: enhancement'},
                                 item_matches=active_item_matches)
                if concurrent_change:
                    self.assertEqual(result['status'], 'interrupted')
                    self.assertEqual(api.writes, [])
                else:
                    self.assertEqual(result['status'], 'complete')
                    self.assertEqual(api.writes, [1])
                    self.assertEqual({label['name'] for label in api.items[1]['labels']},
                                     {'ci', 'enhancement', 'manual', 'type: enhancement'})
        self.assertFalse(active_item_matches(plan['items'][0], {**item, 'type': {'name': 'Bug'}}))
        item.pop('type')
        self.assertFalse(active_item_matches(plan['items'][0], item))

    def test_active_scope_rejects_different_kind_state_or_ambiguous_classification(self):
        for kind, state, labels in (
                ('pull-request', 'open', ['enhancement']),
                ('issue', 'closed', ['enhancement']),
                ('issue', 'open', ['Enhancement']),
                ('issue', 'open', ['enhancement', 'dependencies']),
                ('issue', 'open', ['enhancement', 'type : bug'])):
            with self.subTest(kind=kind, state=state, labels=labels):
                item = closed(1, kind)
                item.update(state=state, labels=[{'name': name} for name in labels])
                with self.assertRaises(ValueError):
                    build_plan(proposal(self.registry, [item], kind), self.choices[:1], self.registry,
                               DISPOSITIONS, kind, active_enhancement=True)

    def test_closed_javascript_requires_matching_native_paths_before_write(self):
        item = closed(4, 'pull-request')
        item['labels'] = [{'name': 'javascript'}, {'name': 'ci'}, {'name': 'type: enhancement'}]
        report = proposal(self.registry, [item], 'pull-request')
        report['itemProposal']['items'][0]['addCandidates'] = [
            {'name': 'tech: javascript', 'evidenceLegacyLabels': ['javascript']}]
        report['proposalSha256'] = fingerprint({k: v for k, v in report.items() if k != 'proposalSha256'})
        snapshot = {'id': item['node_id'], 'number': 4, 'state': 'closed', 'head': '1' * 40,
                    'base': '2' * 40, 'updatedAt': item['updated_at'],
                    'labels': ['ci', 'javascript', 'type: enhancement'],
                    'paths': ['frontend/package.json']}
        selected = [{'number': 4, 'add': ['tech: javascript']}]
        plan = build_plan(report, selected, self.registry, DISPOSITIONS, 'pull-request',
                          observe_js=lambda _: snapshot)
        verify_plan(plan, self.registry, DISPOSITIONS, plan['planSha256'])
        self.assertEqual(plan['mode'], CLOSED_JAVASCRIPT_MODE)
        self.assertTrue(javascript_matches(plan['items'][0], {**item, '_javascript': snapshot}))
        for changed in ({'head': '3' * 40}, {'base': '4' * 40}, {'paths': ['frontend/changed.js']}):
            self.assertFalse(javascript_matches(plan['items'][0], {**item, '_javascript': {**snapshot, **changed}}))
        with self.assertRaises(ValueError):
            build_plan(report, selected, self.registry, DISPOSITIONS, 'pull-request',
                       observe_js=lambda _: {**snapshot, 'paths': ['app.py']})

        class JavascriptAPI(FakeGitHub):
            def labels(self):
                return [{'name': 'tech: javascript', 'color': definition['color'],
                         'description': definition['description']}]

            def issue(self, number):
                current = super().issue(number)
                current['_javascript'] = {**snapshot, 'labels': sorted(label['name'] for label in current['labels']),
                                          'head': self.head, 'updatedAt': current['updated_at']}
                return current

        definition = {**next(label for label in self.registry['labels'] if label['name'] == 'tech: javascript'),
                      'color': self.registry['namespacePolicies']['tech']['color']}
        for drift in (False, True):
            api = JavascriptAPI([item])
            api.head = snapshot['head']

            def emit(entry):
                if drift and entry['event'] == 'write-started':
                    api.head = '7' * 40

            result = execute(plan, self.registry, DISPOSITIONS, api, plan['planSha256'], 0, 1, emit,
                             verifier=verify_plan, allowed_labels={'tech: javascript'}, kind='pull-request',
                             state='closed', item_matches=javascript_matches,
                             post_matches=lambda unit, current: javascript_matches(unit, current, post=True))
            self.assertEqual(result['status'], 'interrupted' if drift else 'complete')
            self.assertEqual(api.writes, [] if drift else [4])
            expected_labels = set(snapshot['labels'])
            if not drift:
                expected_labels.add('tech: javascript')
            self.assertEqual({label['name'] for label in api.items[4]['labels']}, expected_labels)


class HistoricalDuplicateTests(unittest.TestCase):
    def setUp(self):
        self.registry = registry()
        self.definition = next(entry for entry in self.registry['labels'] if entry['name'] == DUPLICATE)
        self.issue = closed(123)
        self.issue.update(state_reason='duplicate', _nativeDuplicate=True)
        self.choices = [{'number': 123, 'add': [DUPLICATE]}]
        self.api = HistoricalAPI([self.issue], self.registry)
        self.api.labels = lambda: [{'name': DUPLICATE, 'description': self.definition['description'],
                                    'color': self.registry['namespacePolicies']['resolution']['color']}]
        self.events = []

    def plan(self):
        return build_plan(proposal(self.registry, [self.issue]), self.choices, self.registry, DISPOSITIONS,
                          'issue', observe_duplicate=self.api.issue)

    def run_plan(self, plan, emit=None):
        return execute(plan, self.registry, DISPOSITIONS, self.api, plan['planSha256'], 0, 1,
                       emit or self.events.append, verifier=verify_plan, allowed_labels={DUPLICATE},
                       kind='issue', state='closed', item_matches=duplicate_matches,
                       post_matches=lambda item, current: duplicate_matches(item, current, post=True))

    def native_response(self):
        source = self.issue
        return {'data': {'rateLimit': {'remaining': 500}, 'repository': {
            'databaseId': REPOSITORY_ID, 'nameWithOwner': REPOSITORY,
            'issue': {'number': source['number'], 'id': source['node_id'], 'state': 'CLOSED',
                      'updatedAt': source['updated_at'], 'stateReason': 'DUPLICATE',
                      'labels': {'nodes': deepcopy(source['labels']), 'totalCount': len(source['labels']),
                                 'pageInfo': {'hasNextPage': False}}},
        }}}

    def test_plan_and_execute_preserve_existing_labels_and_durable_intent(self):
        plan = self.plan()
        self.assertEqual(plan['mode'], CLOSED_DUPLICATE_MODE)
        with self.assertRaisesRegex(ValueError, 'exact approval'):
            verify_plan(plan, self.registry, DISPOSITIONS, '0' * 64)
        self.assertEqual(self.run_plan(plan)['status'], 'complete')
        self.assertEqual(self.api.writes, [123])
        before, after = self.events[1:3]
        self.assertEqual(before['event'], 'write-started')
        self.assertEqual(set(after['afterLabels']), {'enhancement', 'manual', DUPLICATE})

    def test_resolution_conflict_or_unsupported_native_reason_cannot_be_planned(self):
        for label in ('duplicate', 'Resolution : invalid', 'Superseded'):
            with self.subTest(label=label):
                self.issue['labels'].append({'name': label})
                self.api.items[123] = deepcopy(self.issue)
                with self.assertRaisesRegex(ValueError, 'missing or conflicts'):
                    self.plan()
                self.issue['labels'].pop()
        self.api.items[123]['_nativeDuplicate'] = False
        with self.assertRaisesRegex(ValueError, 'differs'):
            self.plan()
        self.assertEqual(self.api.writes, [])

    def test_live_reopen_or_resolution_change_before_post_fails_closed(self):
        plan = self.plan()
        def emit(entry):
            self.events.append(entry)
            if entry['event'] == 'write-started':
                self.api.items[123]['_nativeDuplicate'] = False
        self.assertEqual(self.run_plan(plan, emit)['status'], 'interrupted')
        self.assertEqual(self.events[-1]['event'], 'write-not-attempted')
        self.assertEqual(self.api.writes, [])

    def test_native_and_rest_require_exact_identity_lifecycle_timestamp_and_complete_labels(self):
        self.assertTrue(duplicate_snapshot(123, self.issue, self.native_response()))
        for field, value in (
            ('id', 'other'), ('number', 999), ('state', 'OPEN'), ('updatedAt', '2026-12-24T12:00:01Z'),
            ('labels', {'nodes': [], 'totalCount': 0, 'pageInfo': {'hasNextPage': True}}),
            ('labels', {'nodes': [{'name': 'other'}], 'totalCount': 1, 'pageInfo': {'hasNextPage': False}}),
        ):
            with self.subTest(field=field, value=value):
                response = self.native_response()
                response['data']['repository']['issue'][field] = value
                with self.assertRaises(ValueError):
                    duplicate_snapshot(123, self.issue, response)
        response = self.native_response()
        response['data']['repository']['issue']['stateReason'] = 'NOT_PLANNED'
        self.assertFalse(duplicate_snapshot(123, self.issue, response))
        self.assertFalse(duplicate_snapshot(123, {**self.issue, 'state_reason': None}, self.native_response()))

    def test_native_change_after_post_keeps_outcome_uncertain(self):
        plan = self.plan()
        add = self.api.add
        def add_and_restate(number, labels):
            add(number, labels)
            self.api.items[number]['_nativeDuplicate'] = False
        self.api.add = add_and_restate
        self.assertEqual(self.run_plan(plan)['status'], 'interrupted')
        self.assertEqual(self.events[-1]['event'], 'postcondition-drift')
        self.assertEqual(self.api.writes, [123])


if __name__ == '__main__':
    unittest.main()
