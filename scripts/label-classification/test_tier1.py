"""Qualification and production boundary tests for ordinary PR labels."""
import copy
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock

import ordinary_pr_labels as runner
from apply_pr_classification import REPO, REPO_ID, _pages, snapshot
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
                                'actor': {'id': runner.BOT_ID, 'login': 'github-actions[bot]'},
                                'created_at': '2026-12-26T15:00:00Z'})
        if self.after_write:
            self.after_write()


class Tier1Tests(unittest.TestCase):
    def setUp(self):
        self.registry, self.rules, self.policy = inputs()
        self.dispositions = load(ROOT / '.github/labels/legacy-dispositions.json')
        self.output = []
        self.api = FakeRepository(self.registry)

    def matrix(self):
        return records(self.registry, self.rules, self.policy, self.dispositions)

    def admit(self, name=LABEL):
        row = next(row for row in self.matrix() if row['name'] == name)
        self.policy['admissions'][name] = {'fingerprint': row['admissionFingerprint'],
                                          'evidence': 'https://github.com/Coglatate/Coglatas/issues/1#fixture'}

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

    def test_uncertain_post_halts_later_targets_and_never_retries(self):
        self.admit()
        self.policy['canaryEvidence'] = 'https://github.com/Coglatate/Coglatas/actions/runs/1'
        self.api.pr_numbers = [81, 82]
        self.api.after_write = Mock(side_effect=RuntimeError('lost response'))
        with self.assertRaisesRegex(ValueError, 'unverified write'):
            runner.run(self.api, 'normal', 1, self.policy, self.registry, self.rules,
                       self.dispositions, guard=lambda: None, output=self.output.append)
        self.assertEqual(self.api.writes, [(82, [LABEL])])
        self.assertTrue(any(row['status'] == 'write-outcome-uncertain' for row in self.output))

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
        for mode, message in [('normal', 'canary evidence'), ('canary', 'reviewed PR')]:
            with self.assertRaisesRegex(ValueError, message):
                runner.run(self.api, mode, 1, self.policy, self.registry, self.rules,
                           self.dispositions, guard=None)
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
