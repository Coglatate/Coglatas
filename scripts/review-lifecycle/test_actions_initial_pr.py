import unittest
from pathlib import Path

import actions_initial_pr as actions
from test_apply_initial_pr import FakeAPI, REPOSITORY, active_policy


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

    def execute(self, intent):
        return actions.apply_one(self.api, self.registry, intent, self.sha,
                                 revision_guard=lambda: None, read_native=self.native)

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
