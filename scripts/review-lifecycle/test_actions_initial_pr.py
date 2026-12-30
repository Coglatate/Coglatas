import subprocess
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import Mock, patch

import actions_initial_pr as actions
from test_apply_initial_pr import FakeAPI, REPOSITORY, active_policy
from thread_attention_canary import GitHub


class ActionsInitialTests(unittest.TestCase):
    def setUp(self):
        self.api = FakeAPI()
        self.registry = active_policy()
        self.sha = 'b' * 40
        self.decision = 'REVIEW_REQUIRED'

    def native(self, number):
        return {'number': number, 'state': 'OPEN', 'isDraft': False,
                'headRefOid': self.api.pr['head']['sha'], 'updatedAt': self.api.pr['updated_at'],
                'reviewDecision': self.decision}

    def plan(self):
        return actions.plan(self.api, self.registry, 1, self.sha, self.native)

    def execute(self, intent, **options):
        return actions.apply_one(self.api, self.registry, intent, self.sha,
                                 revision_guard=lambda: None, read_native=self.native, **options)

    def test_bounded_candidate_page_skips_drafts(self):
        def listing(args):
            if args == [f'repos/{REPOSITORY}/pulls?state=open&sort=created&direction=desc&per_page=2&page=1']:
                return [{'number': 3, 'state': 'open', 'draft': True},
                        {'number': 2, 'state': 'open', 'draft': False}]
            return self.api(args)
        self.assertEqual(actions.candidates(listing, 2), [2])

    def test_applies_once_from_retained_intent_without_event(self):
        intent = self.plan()
        self.assertEqual(self.api.writes, 0)
        self.assertEqual(self.execute(intent)['status'], 'applied-and-verified')
        self.assertEqual(self.execute(intent)['status'], 'skipped-drift')
        self.assertEqual(self.api.writes, 1)

    def test_shared_writer_rejection_is_sanitized_and_stops(self):
        intent = self.plan()
        response = Mock(returncode=1,
                        stdout='HTTP/2.0 403 Forbidden\nX-GitHub-Request-Id: AAAA:BBBB:CCCC:DDDD\n\nsecret',
                        stderr='gh: Forbidden (HTTP 403)')
        with patch('thread_attention_canary.subprocess.run', return_value=response) as post:
            result = self.execute(intent, post_label=GitHub().post_label)
        post.assert_called_once()
        self.assertIn('--include', post.call_args.args[0])
        self.assertEqual(self.api.writes, 0)
        self.assertEqual(result, {
            'status': 'write-or-verification-unknown', 'number': 1, 'phase': 'post',
            'postDiagnostics': {'category': 'http-403', 'response': 'http-rejected',
                                'requestId': 'AAAA:BBBB:CCCC:DDDD', 'githubError': 'forbidden'},
        })

    def test_subprocess_failure_during_verification_has_read_phase(self):
        intent = self.plan()
        original_native = self.native
        wrote = False

        def post(number, label):
            nonlocal wrote
            wrote = True
            self.assertEqual((number, label), (1, 'review: required'))

        def native(number):
            if wrote:
                raise subprocess.TimeoutExpired('secret command', 1)
            return original_native(number)

        self.native = native
        writer = Mock(side_effect=post)
        self.assertEqual(self.execute(intent, post_label=writer), {
            'status': 'write-or-verification-unknown', 'number': 1, 'phase': 'post-write-read',
        })
        writer.assert_called_once()

    def test_drift_or_modified_intent_prevents_post(self):
        intent = self.plan()
        self.assertEqual(self.execute({**intent, 'planSha256': 'a' * 64})['status'], 'skipped-drift')
        self.decision = 'APPROVED'
        self.assertEqual(self.execute(intent)['status'], 'skipped-drift')
        self.assertEqual(self.api.writes, 0)

    def test_workflow_is_read_only_and_bound_to_main(self):
        root = Path(__file__).resolve().parents[2]
        workflow = (root / '.github/workflows/initial-pr-triage-observation.yml').read_text(encoding='utf-8')
        self.assertIn("github.ref == 'refs/heads/main'", workflow)
        self.assertIn('--expected-main "$GITHUB_SHA"', workflow)
        self.assertNotIn(': write', workflow)
        self.assertNotIn('--apply', workflow)

    def test_observation_defers_low_quota_and_checks_only_three_prs(self):
        budget = {'resources': {'core': {'remaining': 149}, 'graphql': {'remaining': 30}}}

        def quota(args):
            self.assertEqual(args, ['rate_limit'])
            return budget

        with patch.object(actions, 'candidates', return_value=[5, 4, 3, 2, 1]), \
             patch.object(actions, 'plan', side_effect=[{'status': 'planned'}, ValueError('unavailable'),
                                                        {'status': 'skipped-existing-review'}]) as planner:
            self.assertEqual(actions.observe_candidates(quota, self.registry, self.sha)['status'],
                             'deferred-api-budget')
            planner.assert_not_called()
            budget['resources']['core']['remaining'] = 150
            observed = actions.observe_candidates(quota, self.registry, self.sha)
            self.assertEqual([item['number'] for item in observed['observations']], [5, 4, 3])
            self.assertEqual([item['result']['status'] for item in observed['observations']],
                             ['planned', 'eligibility-unverified', 'skipped-existing-review'])

    def test_scheduled_band_keys_do_not_shift_with_earlier_inventory_churn(self):
        first = [1, 33, 40, 47, 64, 65, 9000]
        second = [3, 4, 32, 33, 40, 47, 64, 65, 9000]
        with patch.object(actions, 'sufficient_budget', return_value=True), \
             patch.object(actions.select_review_batch, 'collect', side_effect=[first, second]), \
             patch.object(actions, 'recent_candidates', return_value=([9000], {})), \
             patch.object(actions, 'plan', return_value={'status': 'planned'}):
            before = actions.observe_window(self.api, self.registry, self.sha, 1)
            after = actions.observe_window(self.api, self.registry, self.sha, 257)
        for result in (before, after):
            self.assertEqual((result['afterExclusive'], result['throughInclusive']), (32, 64))
            self.assertEqual(result['recentNumbers'], [9000])
            self.assertEqual(result['remainingInBand'], 3)
            self.assertEqual(result['aboveRotationLimit'], 1)
        self.assertEqual(before['numbers'], [9000, 33])
        self.assertEqual(after['numbers'], [9000, 40])
        self.assertNotEqual(before['inventorySha256'], after['inventorySha256'])

    def test_full_band_rotates_all_historical_keys_under_stable_inventory(self):
        inventory = list(range(33, 65)) + [9000]
        covered = set()
        with patch.object(actions, 'sufficient_budget', return_value=True), \
             patch.object(actions.select_review_batch, 'collect', return_value=inventory), \
             patch.object(actions, 'recent_candidates', return_value=([9000], {})), \
             patch.object(actions, 'plan', return_value={'status': 'planned'}):
            for cycle in range(96):
                result = actions.observe_window(self.api, self.registry, self.sha, 1 + cycle * 256)
                self.assertEqual(len(result['numbers']), 2)
                self.assertEqual(result['recentNumbers'], [9000])
                if result['historicalRotation'] == 'fixed-band':
                    covered.update(result['historicalNumbers'])
        self.assertEqual(covered, set(range(33, 65)))

    def test_inventory_windows_cover_prs_above_fixed_band_ceiling(self):
        inventory = [9, 35, 9000, 10001]
        covered = set()
        with patch.object(actions, 'sufficient_budget', return_value=True), \
             patch.object(actions.select_review_batch, 'collect', return_value=inventory), \
             patch.object(actions, 'recent_candidates', return_value=([35], {})), \
             patch.object(actions, 'plan', return_value={'status': 'planned'}):
            for window in range(2, 3 * len(inventory), 3):
                result = actions.observe_window(self.api, self.registry, self.sha, window)
                self.assertEqual(result['historicalRotation'], 'inventory')
                self.assertIsNone(result['historicalAfterExclusive'])
                self.assertEqual(len(result['historicalNumbers']), 1)
                covered.update(result['numbers'])
        self.assertEqual(covered, set(inventory))

    def test_scheduled_quota_defers_before_listing_and_reports_exact_window(self):
        with patch.object(actions, 'sufficient_budget', return_value=False), \
             patch.object(actions.select_review_batch, 'collect') as collect:
            self.assertEqual(actions.observe_window(self.api, self.registry, self.sha, 2),
                             {'window': 2, 'afterExclusive': 64, 'throughInclusive': 96,
                              'status': 'deferred-api-budget'})
            collect.assert_not_called()

    def test_recent_window_looks_back_and_reports_burst_overflow(self):
        window = 20
        current = window * actions.WINDOW_SECONDS
        rows = []
        for number, created in [(10, current + 8), (9, current + 7), (8, current + 6), (7, current + 5),
                                (6, current + 4), (5, current + 3), (4, current - 1), (3, current - 900),
                                (2, current - 3601)]:
            stamp = datetime.fromtimestamp(created, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
            rows.append({'number': number, 'state': 'open', 'draft': False, 'created_at': stamp})
        observed, detail = actions.recent_candidates(lambda _: rows, list(range(2, 11)), window)
        self.assertEqual(observed[:7], [10, 9, 8, 7, 6, 5, 4])
        self.assertEqual(detail['recentSlotsOverflow'], 1)
        self.assertEqual(detail['lookbackAfterInclusive'], current - 3600)

    def test_scheduled_runtime_defers_before_any_api_call_at_deadline(self):
        ticks = iter([0, actions.SCHEDULED_SECONDS])
        self.assertEqual(actions.observe_window(self.api, self.registry, self.sha, 2,
                                                clock=lambda: next(ticks))['status'],
                         'deferred-observation-deadline')
