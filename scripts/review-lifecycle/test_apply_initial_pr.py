import unittest
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path
import json
import re

from apply_initial_pr import REPOSITORY, REPOSITORY_ID, run

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
NOW = datetime(2026, 12, 25, 12, 0, tzinfo=timezone.utc)
STAMP = '2026-12-25T12:00:00Z'


def active_policy():
    registry = deepcopy(REGISTRY)
    entry = next(x for x in registry['labels'] if x['name'] == 'review: required')
    entry['automationOwner'] = 'initial-issue-triage'
    entry['automationOwners'] = ['initial-issue-triage', 'initial-pr-triage']
    registry['namespacePolicies']['review']['appliesTo'] = ['issue', 'pull-request']
    return registry


def fixture():
    pr = {'number': 1, 'node_id': 'PR_1', 'state': 'open', 'draft': False, 'updated_at': STAMP,
          'head': {'sha': 'a' * 40}, 'base': {'repo': {'id': REPOSITORY_ID}}}
    return {'action': 'opened', 'number': 1, 'repository': {'id': REPOSITORY_ID, 'full_name': REPOSITORY},
            'pull_request': pr}


class FakeAPI:
    def __init__(self):
        self.pr = deepcopy(fixture()['pull_request'])
        self.labels = ['manual']
        self.writes = 0
        self.pr_reads = 0
        self.change_head_on_read = 0
        self.uncertain = False
        self.repo_id = REPOSITORY_ID
        self.reviews = []
        self.review_reads = 0
        self.review_after_read = 0
        self.review_hook = None
    def __call__(self, args):
        if args[0] == '--method':
            self.writes += 1
            self.labels.append('review: required')
            if self.uncertain:
                raise RuntimeError('uncertain write')
            return []
        path = args[0]
        match = re.search(r'/pulls/1/reviews\?per_page=100&page=(\d+)$', path)
        if match:
            self.review_reads += 1
            if self.review_reads == self.review_after_read:
                self.reviews = [{'id': 1, 'state': 'APPROVED'}]
            if self.review_hook:
                self.review_hook(self.review_reads)
            if not isinstance(self.reviews, list):
                return deepcopy(self.reviews)
            page = int(match.group(1))
            return deepcopy(self.reviews[(page - 1) * 100:page * 100])
        if path == f'repos/{REPOSITORY}':
            return {'id': self.repo_id, 'full_name': REPOSITORY}
        if '/labels/review%3A%20required' in path:
            entry = next(x for x in REGISTRY['labels'] if x['name'] == 'review: required')
            return {'name': 'review: required', 'color': REGISTRY['namespacePolicies']['review']['color'], 'description': entry['description']}
        if '/issues/1/labels?' in path:
            return [{'name': name} for name in self.labels]
        if path.endswith('/issues/1'):
            return {'number': 1, 'node_id': 'PR_1', 'state': 'open', 'updated_at': STAMP,
                    'labels': [], 'pull_request': {}}
        if path.endswith('/pulls/1'):
            self.pr_reads += 1
            result = deepcopy(self.pr)
            if self.pr_reads == self.change_head_on_read:
                result['head']['sha'] = 'b' * 40
            return result
        raise AssertionError(args)


class InitialPRTests(unittest.TestCase):
    def setUp(self):
        self.api = FakeAPI()
        self.registry = active_policy()
        self.event = fixture()
        self.receipts = []
    def invoke(self, **kwargs):
        return run(self.api, self.registry, self.event, trusted_event=True, now=NOW, **kwargs)
    def test_opened_and_ready_events_apply_additively(self):
        for action in ('opened', 'ready_for_review'):
            self.api = FakeAPI()
            self.event['action'] = action
            result = self.invoke(apply=True, audit=self.receipts.append)
            self.assertEqual(result['status'], 'applied-and-verified')
            self.assertEqual(self.api.labels, ['manual', 'review: required'])
            self.assertEqual(self.receipts[-1]['event'], 'write-started')
    def test_existing_review_or_draft_are_preserved(self):
        self.api.labels.append('Review: approved')
        self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'], 'skipped-existing-review')
        self.api.labels = ['manual']
        self.event['pull_request']['draft'] = self.api.pr['draft'] = True
        self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'], 'skipped-draft')
        self.assertEqual(self.api.writes, 0)

    def test_native_review_history_prevents_initial_label_for_each_event(self):
        for action in ('opened', 'ready_for_review'):
            for state in ('APPROVED', 'CHANGES_REQUESTED', 'DISMISSED', 'PENDING'):
                with self.subTest(action=action, state=state):
                    self.api = FakeAPI()
                    self.api.reviews = [{'id': 1, 'state': state}]
                    self.event['action'] = action
                    self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'],
                                     'skipped-existing-native-review')
                    self.assertEqual(self.api.writes, 0)

    def test_comment_only_history_allows_initial_review_across_pages(self):
        for action in ('opened', 'ready_for_review'):
            with self.subTest(action=action):
                self.api = FakeAPI()
                self.event['action'] = action
                self.api.reviews = [{'id': n, 'state': 'COMMENTED', 'submitted_at': STAMP}
                                    for n in range(1, 102)]
                self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'],
                                 'applied-and-verified')
                self.assertEqual(self.api.writes, 1)

    def test_later_page_substantive_review_and_exhausted_budget_stop(self):
        for state in ('APPROVED', 'CHANGES_REQUESTED', 'DISMISSED', 'PENDING'):
            with self.subTest(state=state):
                self.api = FakeAPI()
                self.api.reviews = [{'id': n, 'state': 'COMMENTED', 'submitted_at': STAMP}
                                    for n in range(1, 102)] + [{'id': 102, 'state': state}]
                self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'],
                                 'skipped-existing-native-review')
                self.assertEqual(self.api.writes, 0)
        self.api = FakeAPI()
        self.api.reviews = [{'id': n, 'state': 'COMMENTED', 'submitted_at': STAMP}
                            for n in range(1, 501)]
        with self.assertRaises(ValueError):
            self.invoke(apply=True, audit=self.receipts.append)
        self.assertEqual(self.api.writes, 0)

    def test_review_page_churn_and_duplicates_cannot_authorize_write(self):
        self.api.reviews = [{'id': n, 'state': 'COMMENTED', 'submitted_at': STAMP}
                            for n in range(1, 102)]
        def churn(read):
            if read == 3:
                self.api.reviews.pop(0)
        self.api.review_hook = churn
        with self.assertRaises(ValueError):
            self.invoke(apply=True, audit=self.receipts.append)
        self.assertEqual(self.api.writes, 0)
        self.api = FakeAPI()
        self.api.reviews = [{'id': 1, 'state': 'COMMENTED', 'submitted_at': STAMP}] * 2
        with self.assertRaises(ValueError):
            self.invoke(apply=True, audit=self.receipts.append)
        self.assertEqual(self.api.writes, 0)

    def test_new_comment_during_intent_stops_and_after_write_is_drift(self):
        new = {'id': 1, 'state': 'COMMENTED', 'submitted_at': STAMP}
        self.api.review_hook = lambda read: self.api.reviews.append(new) if read == 3 else None
        self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'], 'skipped-drift')
        self.assertEqual(self.api.writes, 0)
        self.api = FakeAPI()
        self.api.review_hook = lambda read: self.api.reviews.append(new) if read == 5 else None
        self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'], 'postcondition-drift')
        self.assertEqual(self.api.writes, 1)

    def test_review_arriving_during_intent_stops_write_and_after_write_is_drift(self):
        self.api.review_after_read = 3
        self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'],
                         'skipped-existing-native-review')
        self.assertEqual(self.api.writes, 0)
        self.api = FakeAPI()
        self.api.review_after_read = 5
        self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'], 'postcondition-drift')
        self.assertEqual(self.api.writes, 1)

    def test_malformed_review_history_never_authorizes_write(self):
        for invalid in (None, {}, [1, 2]):
            with self.subTest(invalid=invalid):
                self.api = FakeAPI()
                self.api.reviews = invalid
                with self.assertRaises(ValueError):
                    self.invoke(apply=True, audit=self.receipts.append)
                self.assertEqual(self.api.writes, 0)

    def test_final_guard_runs_after_review_history_before_post(self):
        def paused():
            self.assertEqual(self.api.review_reads, 4)
            raise ValueError('paused')
        with self.assertRaises(ValueError):
            self.invoke(apply=True, audit=self.receipts.append, before_post=paused)
        self.assertEqual(self.api.writes, 0)

    def test_event_expiration_during_second_review_read_prevents_post(self):
        state = {'now': NOW}
        self.api.review_hook = lambda read: state.update(now=NOW + timedelta(minutes=11)) if read == 3 else None
        with self.assertRaises(ValueError):
            self.invoke(apply=True, audit=self.receipts.append, clock=lambda: state['now'])
        self.assertEqual(self.api.writes, 0)

    def test_event_expiration_during_final_guard_prevents_post(self):
        state = {'now': NOW}
        def guard():
            state['now'] = NOW + timedelta(minutes=11)
        with self.assertRaises(ValueError):
            self.invoke(apply=True, audit=self.receipts.append,
                        clock=lambda: state['now'], before_post=guard)
        self.assertEqual(self.api.writes, 0)

    def test_pr_and_label_drift_during_second_review_read_prevent_post(self):
        for drift in ('head', 'draft', 'labels'):
            with self.subTest(drift=drift):
                self.api = FakeAPI()
                def mutate(read):
                    if read != 3:
                        return
                    if drift == 'head':
                        self.api.pr['head']['sha'] = 'b' * 40
                    elif drift == 'draft':
                        self.api.pr['draft'] = True
                    else:
                        self.api.labels.append('review: approved')
                self.api.review_hook = mutate
                if drift == 'labels':
                    self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'], 'skipped-drift')
                else:
                    with self.assertRaises(ValueError):
                        self.invoke(apply=True, audit=self.receipts.append)
                self.assertEqual(self.api.writes, 0)

    def test_whitespace_and_case_variants_of_manual_review_are_preserved(self):
        for label in (' review: approved', '  ReViEw: pending  ', '\treview: changes-requested',
                      'Review : approved', 'review\t: pending'):
            with self.subTest(label=label):
                self.api = FakeAPI()
                self.api.labels.append(label)
                self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'], 'skipped-existing-review')
                self.assertEqual(self.api.writes, 0)
    def test_policy_and_untrusted_source_reject_before_write(self):
        with self.assertRaises(ValueError):
            run(self.api, self.registry, self.event, now=NOW, apply=True, audit=self.receipts.append)
        self.registry = deepcopy(REGISTRY)
        next(x for x in self.registry['labels'] if x['name'] == 'review: required').pop('automationOwners', None)
        with self.assertRaises(ValueError):
            self.invoke(apply=True, audit=self.receipts.append)
        self.assertEqual(self.api.writes, 0)

    def test_partial_or_forged_pr_ownership_is_rejected(self):
        for owners, primary in ((['initial-pr-triage'], 'initial-issue-triage'),
                                (['initial-pr-triage', 'initial-issue-triage'], 'initial-pr-triage'),
                                (['initial-pr-triage', 'other'], 'initial-issue-triage')):
            self.registry = active_policy()
            entry = next(x for x in self.registry['labels'] if x['name'] == 'review: required')
            entry['automationOwner'], entry['automationOwners'] = primary, owners
            with self.subTest(owners=owners, primary=primary), self.assertRaises(ValueError):
                self.invoke(apply=True, audit=self.receipts.append)
        self.assertEqual(self.api.writes, 0)
    def test_event_freshness_and_repository_identity_rejected(self):
        self.event['pull_request']['updated_at'] = '2026-12-25T11:00:00Z'
        with self.assertRaises(ValueError):
            self.invoke(apply=True, audit=self.receipts.append)
        self.event = fixture()
        self.api.repo_id += 1
        with self.assertRaises(ValueError):
            self.invoke(apply=True, audit=self.receipts.append)
        self.assertEqual(self.api.writes, 0)
    def test_new_head_before_write_and_receipt_failure_stop(self):
        self.api.change_head_on_read = 2
        with self.assertRaises(ValueError):
            self.invoke(apply=True, audit=self.receipts.append)
        self.assertEqual(self.api.writes, 0)
        self.api = FakeAPI()
        def no_storage(_):
            raise OSError('receipt unavailable')
        with self.assertRaises(OSError):
            self.invoke(apply=True, audit=no_storage)
        self.assertEqual(self.api.writes, 0)
    def test_uncertain_write_and_postcondition_drift_reported(self):
        self.api.uncertain = True
        self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'], 'write-or-verification-unknown')
        self.api = FakeAPI()
        self.api.change_head_on_read = 5
        self.assertEqual(self.invoke(apply=True, audit=self.receipts.append)['status'], 'postcondition-drift')


if __name__ == '__main__':
    unittest.main()
