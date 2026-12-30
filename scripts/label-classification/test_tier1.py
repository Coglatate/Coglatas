"""Qualification and production boundary tests for ordinary PR labels."""
import copy
import unittest
from datetime import datetime, timedelta, timezone
from functools import partial
from unittest.mock import Mock, patch

import ordinary_pr_labels as runner
from apply_pr_classification import REPO, REPO_ID, _pages, snapshot
from ordinary_canary_receipt import APPLY_STEP, BOT_ID, OBSERVE_STEP, WORKFLOW, configuration_sha, verify_receipt
from tier1_qualification import HERE, ROOT, inputs, load, records, report

LABEL = 'component: export'
WHEN = datetime(2026, 12, 26, 15, tzinfo=timezone.utc)


class FakeRepository:
    def __init__(self, registry, path='src/Coglatas.Application/TenantExports/ITenantExportService.cs'):
        self.registry = registry
        self.path = path
        self.labels = ['manual']
        self.writes = []
        self.events = []
        self.after_write = None
        self.remaining = 500
        self.base_ref = 'main'
        self.pr_numbers = [81]
        self.event_time = WHEN.strftime('%Y-%m-%dT%H:%M:%SZ')

    def read(self, endpoint):
        if endpoint == 'rate_limit':
            return {'resources': {'core': {'remaining': self.remaining}}}
        if endpoint == f'repos/{REPO}':
            return {'id': REPO_ID, 'full_name': REPO}
        route = endpoint.removeprefix(f'repos/{REPO}/')
        if route == 'pulls?per_page=100&page=1':
            return [{'number': number, 'draft': False, 'base': {'ref': self.base_ref}}
                    for number in self.pr_numbers]
        if route.endswith('/files?per_page=100&page=1'):
            return [{'filename': self.path, 'status': 'modified'}]
        if route.endswith('/labels?per_page=100&page=1'):
            return [{'name': name} for name in self.labels]
        if route.endswith('/events?per_page=100&page=1'):
            return copy.deepcopy(self.events)
        if route.startswith('pulls/'):
            number = int(route.split('/')[1])
            return {'number': number, 'node_id': f'PR_{number}', 'state': 'open', 'draft': False,
                    'updated_at': '2026-12-26T14:59:00Z', 'head': {'sha': 'a' * 40},
                    'base': {'sha': 'b' * 40, 'repo': {'id': REPO_ID}, 'ref': self.base_ref},
                    'changed_files': 1, 'user': {'id': 1, 'login': 'user', 'type': 'User'}}
        if route.startswith('labels/'):
            from urllib.parse import unquote
            name = unquote(route.removeprefix('labels/'))
            item = next(row for row in self.registry['labels'] if row['name'] == name)
            return {'name': name, 'description': item['description'],
                    'color': self.registry['namespacePolicies'][item['namespace']]['color']}
        raise AssertionError(f'unexpected read: {endpoint}')

    def add_many(self, number, additions):
        self.writes.append((number, additions))
        self.labels.extend(additions)
        for label in additions:
            self.events.append({'event': 'labeled', 'label': {'name': label}, 'id': len(self.events) + 1,
                                'actor': {'id': BOT_ID, 'login': 'github-actions[bot]'},
                                'created_at': self.event_time})
        if self.after_write:
            self.after_write()


class Tier1Tests(unittest.TestCase):
    def setUp(self):
        self.registry, self.rules, checked_in_policy = inputs()
        self.policy = {**checked_in_policy, 'admissions': {}, 'canary': None,
                       'canaryEvidence': None, 'resumeAfterRun': None}
        self.dispositions = load(ROOT / '.github/labels/legacy-dispositions.json')
        self.output = []
        self.api = FakeRepository(self.registry)

    def test_checked_in_policy_has_exact_admissions_and_canary(self):
        registry, rules, policy = inputs()
        rows = records(registry, rules, policy, self.dispositions)
        admitted = {row['name'] for row in rows if row['productionEligible']}
        self.assertEqual(admitted, set(policy['admissions']))
        if policy['canary'] is not None:
            runner.reviewed_canary(policy['canary'], admitted)

    def matrix(self):
        return records(self.registry, self.rules, self.policy, self.dispositions)

    def admit(self, name=LABEL):
        row = next(row for row in self.matrix() if row['name'] == name)
        self.policy['admissions'][name] = {'fingerprint': row['admissionFingerprint'],
                                          'evidence': 'https://github.com/Coglatate/Coglatas/issues/1#fixture'}

    def configure_canary(self):
        self.admit()
        self.policy['canaryEvidence'] = None
        self.policy['canary'] = {'number': 81, 'head': 'a' * 40, 'label': LABEL, 'runNumber': 1}

    def prepare_native_receipt(self):
        self.configure_canary()
        self.policy['canaryEvidence'] = {
            **self.policy['canary'], 'runId': 10, 'mainSha': 'c' * 40, 'nativeEventId': 100,
            'configSha256': configuration_sha(self.registry, self.rules, self.policy),
        }
        self.api.events.append({'id': 100, 'event': 'labeled', 'label': {'name': LABEL},
                                'actor': {'id': BOT_ID, 'login': 'github-actions[bot]'},
                                'created_at': self.api.event_time})
        self.native_run = {'id': 10, 'workflow_id': 20, 'path': f'.github/workflows/{WORKFLOW}',
                           'event': 'workflow_dispatch', 'run_attempt': 1, 'run_number': 1, 'head_branch': 'main',
                           'head_sha': 'c' * 40, 'repository': {'id': REPO_ID}, 'head_repository': {'id': REPO_ID},
                           'status': 'completed', 'conclusion': 'success'}
        self.native_jobs = [
            {'name': job, 'run_id': 10, 'head_sha': 'c' * 40, 'status': 'completed', 'conclusion': 'success',
             'steps': [{'name': OBSERVE_STEP if job == 'observe' else
                        f'{APPLY_STEP} [{self.policy["canaryEvidence"]["configSha256"]}]',
                        'status': 'completed', 'conclusion': 'success',
                        'started_at': '2026-12-26T14:58:00Z' if job == 'observe' else '2026-12-26T14:59:00Z',
                        'completed_at': '2026-12-26T14:58:59Z' if job == 'observe' else '2026-12-26T15:01:00Z'}]}
            for job in ('observe', 'apply')
        ]

    def read_actions(self, endpoint):
        if endpoint == 'runs/10':
            return self.native_run
        if endpoint == 'runs/10/attempts/1/jobs?per_page=100':
            return {'total_count': 2, 'jobs': self.native_jobs}
        raise AssertionError(f'unexpected Actions path: {endpoint}')

    def read_workflow(self, endpoint):
        self.assertEqual(endpoint, '')
        return {'id': 20}

    def run_mode(self, mode, number=1, **options):
        return runner.run(self.api, mode, number, self.policy, self.registry, self.rules, self.dispositions,
                          guard=options.pop('guard', lambda: None), output=self.output.append, **options)

    def test_inventory_is_exact_and_new_names_do_not_gain_admission(self):
        self.registry['labels'].append({'name': 'component: fixture', 'namespace': 'component',
                                        'description': 'A newly registered fixture', 'lifecycle': 'active'})
        rows = self.matrix()
        self.assertCountEqual([row['name'] for row in rows], [row['name'] for row in self.registry['labels']])
        for row in rows:
            if row['classification'] != 1:
                self.assertTrue(row['exclusionRationale'], row['name'])
        row = next(row for row in rows if row['name'] == 'component: fixture')
        self.assertFalse(row['productionEligible'])

    def test_positive_negative_and_incomplete_fixtures_cover_every_owned_rule(self):
        fixtures = load(HERE / 'tier1_rule_fixtures.json')
        self.assertEqual(set(fixtures), {row['name'] for row in self.matrix() if row['admissionFingerprint']})
        for name, fixture in fixtures.items():
            with self.subTest(label=name):
                self.assertTrue((ROOT / fixture['matched']).is_file())
                for key, expected in [('matched', True), ('unmatched', False)]:
                    api = FakeRepository(self.registry, fixture[key])
                    _, candidates = runner.predicted(api, frozenset({name}), 81, self.registry,
                                                     self.rules, self.dispositions)
                    self.assertEqual(candidates, [name] if expected else [])
                api = FakeRepository(self.registry, fixture['matched'])
                read = api.read
                api.read = lambda endpoint: [] if '/files?' in endpoint else read(endpoint)
                with self.assertRaisesRegex(ValueError, 'incomplete'):
                    runner.predicted(api, frozenset({name}), 81, self.registry, self.rules, self.dispositions)

    def test_labels_are_observed_by_exact_name_description_and_color(self):
        live = [self.api.read(f'repos/{REPO}/labels/{LABEL}')]
        summarize = lambda: report(self.registry, self.rules, self.policy, self.dispositions, live)
        self.assertEqual(summarize()['liveDefinitions']['exact'], 1)
        live[0]['name'] = LABEL.upper()
        self.assertEqual(summarize()['liveDefinitions']['drift'], 1)

    def test_unknown_and_stale_admissions_fail_closed(self):
        self.admit()
        self.rules['rules'].append({'path': 'fixture.cs', 'labels': [LABEL]})
        with self.assertRaisesRegex(ValueError, 'stale exact admission'):
            self.matrix()
        self.policy['admissions'] = {'component:*': {}}
        with self.assertRaisesRegex(ValueError, 'unknown canonical'):
            self.matrix()

    def write(self, additions=None, guard=lambda: None, clock=lambda: WHEN):
        return runner.write_batch(self.api, 81, snapshot(self.api, 81),
                                  additions or [LABEL], frozenset({LABEL}), self.registry, self.rules,
                                  self.dispositions, guard, context={}, output=self.output.append, clock=clock)

    def apply_canary(self, **options):
        write_batch = partial(runner.write_batch, clock=lambda: WHEN)
        with patch.object(runner, 'write_batch', write_batch):
            self.run_mode('canary', **options)

    def test_addition_is_exact_observed_and_idempotent(self):
        self.assertEqual(self.write(), 'applied-and-verified')
        self.assertEqual(self.api.writes, [(81, [LABEL])])
        self.assertEqual(self.output[-1]['nativeLabelEvents'], {LABEL: 1})
        self.assertEqual(self.output[-1]['afterLabels'], sorted(['manual', LABEL]))
        self.assertEqual(self.write(), 'skipped-evidence-drift')
        self.assertEqual(len(self.api.writes), 1)

    def test_unqualified_case_variant_and_unrelated_label_have_no_write(self):
        for attempted in ('ci', LABEL.upper(), 'component: realtime', 'control: do-not-merge'):
            with self.subTest(attempted=attempted), self.assertRaisesRegex(ValueError, 'allowlist'):
                self.write([attempted])
        self.assertFalse(self.api.writes)

    def test_conflicting_human_label_and_wrong_base_withhold(self):
        self.api.labels.append(' Component : human')
        self.assertEqual(self.write(), 'skipped-evidence-drift')
        self.api.base_ref = 'unreviewed'
        with self.assertRaisesRegex(ValueError, 'lifecycle'):
            self.write()
        self.assertFalse(self.api.writes)

    def test_emergency_guard_and_stale_reads_deny_post(self):
        stop_on_final_check = Mock(side_effect=[None, ValueError('workflow disabled')])
        with self.assertRaisesRegex(ValueError, 'disabled'):
            self.write(guard=stop_on_final_check)
        times = iter([WHEN, WHEN + timedelta(seconds=61)])
        self.assertEqual(self.write(clock=lambda: next(times)), 'skipped-evidence-expired')
        self.assertFalse(self.api.writes)

    def test_concurrent_edit_before_or_after_post_is_respected(self):
        self.assertEqual(self.write(guard=lambda: self.api.labels.append('manual-concurrent')),
                         'skipped-evidence-drift')
        self.assertFalse(self.api.writes)
        self.api.after_write = lambda: self.api.labels.append('another-human-label')
        self.assertEqual(self.write(), 'postcondition-drift')
        self.assertIn('another-human-label', self.api.labels)

    def test_concurrent_edit_in_final_guard_prevents_post(self):
        final_check = iter((False, True))

        def check():
            if next(final_check):
                self.api.labels.append('another-human-label')

        self.assertEqual(self.write(guard=check), 'skipped-evidence-drift')
        self.assertFalse(self.api.writes)

    def transient_label_activity(self):
        for kind in ('labeled', 'unlabeled'):
            self.api.events.append({
                'event': kind, 'label': {'name': 'temporary-label'}, 'id': len(self.api.events) + 1,
                'actor': {'id': 2, 'login': 'other-writer'}, 'created_at': self.api.event_time,
            })

    def test_recent_native_mutations_prevent_post_even_if_label_state_matches(self):
        self.assertEqual(self.write(guard=self.transient_label_activity), 'skipped-evidence-drift')
        self.assertFalse(self.api.writes)
        self.assertEqual(self.api.labels, ['manual'])

    def test_transient_concurrent_native_label_activity_is_not_verified(self):
        self.api.after_write = self.transient_label_activity
        self.assertEqual(self.write(), 'write-outcome-uncertain')
        self.assertEqual(self.api.writes, [(81, [LABEL])])
        self.assertEqual(self.api.labels, ['manual', LABEL])
        self.assertEqual(self.output[-1]['status'], 'write-outcome-uncertain')

    def test_uncertain_post_halts_later_targets_and_never_retries(self):
        self.prepare_native_receipt()
        self.api.pr_numbers = [81, 82]
        self.api.after_write = Mock(side_effect=RuntimeError('lost response'))
        with self.assertRaisesRegex(ValueError, 'unverified write'):
            self.run_mode('normal', 2, read_actions=self.read_actions, read_workflow=self.read_workflow)
        self.assertEqual(self.api.writes, [(82, [LABEL])])
        self.assertTrue(any(row['status'] == 'write-outcome-uncertain' for row in self.output))

    def test_prewrite_drift_halts_later_targets(self):
        self.prepare_native_receipt()
        self.api.pr_numbers = [81, 82]
        with patch.object(runner, 'write_batch', return_value='skipped-evidence-drift') as write:
            with self.assertRaisesRegex(ValueError, 'skipped-evidence-drift'):
                self.run_mode('normal', 2, read_actions=self.read_actions, read_workflow=self.read_workflow)
        write.assert_called_once()
        self.assertFalse(self.api.writes)

    def test_dry_run_has_no_write_method_and_exposes_unadmitted_candidates(self):
        runner.run(runner.ReadOnly(self.api), 'dry-run', 1, self.policy, self.registry, self.rules,
                   self.dispositions, guard=None, output=self.output.append)
        self.assertIn(LABEL, self.output[0]['candidates'])
        self.assertEqual(self.output[0]['plannedAdditions'], [])
        self.assertFalse(self.api.writes)

    def test_normal_and_canary_require_reviewed_evidence(self):
        with self.assertRaisesRegex(ValueError, 'no reviewed'):
            runner.run(self.api, 'normal', 1, self.policy, self.registry, self.rules,
                       self.dispositions, guard=None)
        self.admit()
        self.policy['canary'] = None
        self.policy['canaryEvidence'] = 'https://github.com/Coglatate/Coglatas/actions/runs/10'
        for mode, message in [('normal', 'canary receipt'), ('canary', 'reviewed PR')]:
            with self.assertRaisesRegex(ValueError, message):
                runner.run(self.api, mode, 1, self.policy, self.registry, self.rules,
                           self.dispositions, guard=None)
        self.assertFalse(self.api.writes)

    def test_dry_run_reports_planned_and_deferred_additions_under_normal_post_cap(self):
        self.admit()
        self.api.pr_numbers = [81, 82, 83]
        self.run_mode('dry-run')
        candidates = self.output[:-1]
        self.assertEqual([row['plannedAdditions'] for row in candidates], [[LABEL], [LABEL], []])
        self.assertEqual(candidates[-1]['deferredAdditions'], [LABEL])
        self.assertEqual(self.output[-1]['plannedPosts'], 2)
        self.assertEqual(self.output[-1]['attempts'], 0)
        self.assertFalse(self.api.writes)

    def test_canary_preflight_is_exact_and_apply_requires_identical_native_prestate(self):
        self.configure_canary()
        self.api.pr_numbers = [82]
        preflight = self.run_mode('dry-run', preflight=True, dispatched_canary=True)
        self.assertEqual(self.output[0]['number'], 81)
        self.assertEqual(self.output[0]['plannedAdditions'], [LABEL])
        self.assertEqual(self.output[0]['evidenceSha256'], preflight['prestate'])
        self.assertFalse(self.api.writes)
        with self.assertRaisesRegex(ValueError, 'read-only preflight'):
            self.run_mode('canary')
        self.api.labels.append('human change')
        with self.assertRaisesRegex(ValueError, 'unchanged native prestate'):
            self.run_mode('canary', canary_prestate=preflight['prestate'],
                          canary_config_sha=preflight['config-sha256'])
        self.assertFalse(self.api.writes)

    def test_canary_can_be_preflighted_manually_before_the_reviewed_dispatch_number(self):
        self.configure_canary()
        self.policy['canary']['runNumber'] = 2
        self.run_mode('dry-run', preflight=True)
        with self.assertRaisesRegex(ValueError, 'run number'):
            self.run_mode('dry-run', preflight=True, dispatched_canary=True)
        self.assertFalse(self.api.writes)

    def test_canary_requires_one_verified_mutation(self):
        self.configure_canary()
        preflight = self.run_mode('dry-run', preflight=True, dispatched_canary=True)
        apply_options = {'canary_prestate': preflight['prestate'], 'canary_config_sha': preflight['config-sha256']}
        for outcome in ('skipped-evidence-drift', 'skipped-evidence-expired', 'write-outcome-uncertain'):
            with self.subTest(outcome=outcome), patch.object(runner, 'write_batch', return_value=outcome):
                with self.assertRaisesRegex(ValueError, 'did not produce a verified mutation'):
                    self.run_mode('canary', **apply_options)
        self.apply_canary(**apply_options)
        self.assertEqual(self.api.writes, [(81, [LABEL])])
        self.assertEqual(self.output[-2]['status'], 'applied-and-verified')
        self.assertEqual(self.output[-2]['canaryRunNumber'], 1)
        self.assertEqual(self.output[-2]['canaryConfigSha256'],
                         configuration_sha(self.registry, self.rules, self.policy))

    def test_canary_rejects_new_native_event_from_before_write_checkpoint(self):
        self.configure_canary()
        preflight = self.run_mode('dry-run', preflight=True, dispatched_canary=True)
        self.api.event_time = (WHEN - timedelta(seconds=1)).strftime('%Y-%m-%dT%H:%M:%SZ')
        with self.assertRaisesRegex(ValueError, r'did not produce a verified mutation \(write-outcome-uncertain\)'):
            self.apply_canary(canary_prestate=preflight['prestate'], canary_config_sha=preflight['config-sha256'])
        self.assertEqual(self.api.writes, [(81, [LABEL])])
        self.assertEqual(self.output[-1]['status'], 'write-outcome-uncertain')

    def test_canary_preflight_rejects_stale_live_metadata_and_head(self):
        self.configure_canary()
        self.policy['canary']['head'] = 'b' * 40
        with self.assertRaisesRegex(ValueError, 'head or candidate eligibility'):
            self.run_mode('dry-run', preflight=True)
        self.policy['canary']['head'] = 'a' * 40
        read = self.api.read
        self.api.read = lambda endpoint: {'name': LABEL} if '/labels/component' in endpoint else read(endpoint)
        with self.assertRaisesRegex(ValueError, 'live label definition'):
            self.run_mode('dry-run', preflight=True)
        self.assertFalse(self.api.writes)

    def test_metadata_is_rechecked_after_post_and_late_preflight_metadata_expires(self):
        read = self.api.read
        self.api.read = lambda endpoint: ({'name': LABEL} if '/labels/component' in endpoint and self.api.writes
                                          else read(endpoint))
        times = iter([WHEN, WHEN + timedelta(seconds=61)])
        self.assertEqual(self.write(clock=lambda: next(times)), 'skipped-evidence-expired')
        self.assertFalse(self.api.writes)
        self.assertEqual(self.write(), 'write-outcome-uncertain')
        self.assertEqual(self.api.writes, [(81, [LABEL])])

    def test_promotion_verifies_configuration_run_jobs_apply_step_and_native_event(self):
        self.prepare_native_receipt()
        allowed = frozenset({LABEL})

        def verify():
            return verify_receipt(self.api, self.read_actions, self.read_workflow, policy=self.policy,
                                  allowed=allowed, run_number=2,
                                  config_sha=configuration_sha(self.registry, self.rules, self.policy))

        self.assertEqual(verify(), self.policy['canaryEvidence'])
        self.registry['labels'].append({'name': 'component: unrelated-fixture', 'namespace': 'component',
                                        'description': 'An unrelated unadmitted label', 'lifecycle': 'active'})
        self.assertEqual(verify(), self.policy['canaryEvidence'])
        self.rules['rules'].append({'path': self.api.path, 'labels': ['component: realtime']})
        with self.assertRaisesRegex(ValueError, 'receipt for this configuration'):
            verify()
        self.rules['rules'].pop()
        with patch.dict(self.policy['admissions'][LABEL], {'fingerprint': 'c' * 64}):
            with self.assertRaisesRegex(ValueError, 'receipt for this configuration'):
                verify()
        for key, wrong in [('event', 'schedule'), ('run_attempt', 2), ('head_sha', 'e' * 40), ('workflow_id', 21)]:
            with self.subTest(key=key), patch.dict(self.native_run, {key: wrong}):
                with self.assertRaisesRegex(ValueError, 'first-attempt main workflow dispatch'):
                    verify()
        with patch.dict(self.native_jobs[-1], {'conclusion': 'skipped'}):
            with self.assertRaisesRegex(ValueError, 'successful observe and write jobs'):
                verify()
        with patch.dict(self.native_jobs[-1]['steps'][0], {'conclusion': 'skipped'}):
            with self.assertRaisesRegex(ValueError, 'step has no successful execution'):
                verify()
        with patch.dict(self.native_jobs[-1]['steps'][0], {'name': APPLY_STEP}):
            with self.assertRaisesRegex(ValueError, 'step has no successful execution'):
                verify()
        with patch.dict(self.native_jobs[0]['steps'][0], {'completed_at': '2026-12-26T14:59:01Z'}):
            with self.assertRaisesRegex(ValueError, 'preflight did not complete before apply'):
                verify()
        with patch.dict(self.api.events[0], {'created_at': '2026-12-26T15:02:00Z'}):
            with self.assertRaisesRegex(ValueError, 'ambiguous actor, identity or timestamp'):
                verify()
        with patch.dict(self.api.events[0], {'id': 101}):
            with self.assertRaisesRegex(ValueError, 'native event is absent'):
                verify()
        self.assertFalse(self.api.writes)

    def test_rate_budget_and_unfinished_pagination_fail_closed(self):
        self.api.remaining = 1
        with self.assertRaisesRegex(ValueError, 'rate budget'):
            snapshot(self.api, 81)
        api = Mock()
        api.read.side_effect = [list(range(100)), [100]]
        self.assertEqual(_pages(api, 'safe', 2), list(range(101)))
        api.read.side_effect = None
        api.read.return_value = list(range(100))
        with self.assertRaisesRegex(ValueError, 'pagination limit'):
            _pages(api, 'safe', 2)
        self.assertFalse(self.api.writes)

    def test_failed_run_cannot_be_hidden_by_a_later_successful_dry_run(self):
        rows = [{'run_number': index, 'status': 'completed', 'run_attempt': 1, 'conclusion': conclusion}
                for index, conclusion in [(1, 'failure'), (2, 'success'), (3, None)]]
        read = lambda page: {'workflow_runs': rows if page == 1 else []}
        with self.assertRaisesRegex(ValueError, 'run number 1'):
            runner.check_prior_runs(read, 3, None)
        runner.check_prior_runs(read, 3, 1)
        rows[2]['conclusion'] = 'success'
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            runner.check_prior_runs(read, 4, 1)

    def test_native_event_requires_expected_actor_and_a_new_event(self):
        self.api.add_many(81, [LABEL])
        events = {row['id']: row for row in self.api.events}
        with self.assertRaisesRegex(ValueError, 'missing'):
            runner.verified_events(events, {1}, [LABEL], WHEN)
        events[1]['actor']['id'] = 1
        with self.assertRaisesRegex(ValueError, 'ambiguous'):
            runner.verified_events(events, set(), [LABEL], WHEN)
