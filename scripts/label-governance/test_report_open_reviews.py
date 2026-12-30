import importlib.util
import json
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('review_report', Path(__file__).with_name('report-open-reviews.py'))
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)


def connection(nodes, total=None, more=False):
    return {'totalCount': len(nodes) if total is None else total, 'pageInfo': {'hasNextPage': more}, 'nodes': nodes}


def pr(number, requests=0, unresolved=0, draft=False, decision=None):
    return {'number': number, 'isDraft': draft, 'reviewDecision': decision,
            'reviewRequests': connection([{'requestedReviewer': {'__typename': 'User'}}] * requests),
            'reviewThreads': connection([{'isResolved': False}] * unresolved)}


def page(nodes, total, more=False, cursor=None):
    return {'data': {'rateLimit': {'remaining': 900}, 'repository': {'nameWithOwner': 'org/repo',
        'pullRequests': {'totalCount': total, 'pageInfo': {'hasNextPage': more, 'endCursor': cursor}, 'nodes': nodes}}}}


def review_history(item, *states):
    item.update(headRefOid='a' * 40, author={'login': 'author'}, headRef={'target': {
        'oid': 'a' * 40, 'tree': {'oid': 'd' * 40},
        'parents': {'totalCount': 1, 'nodes': [{'oid': 'b' * 40}]},
    }}, latestOpinionatedReviews=connection([
        {'state': state, 'author': {'login': f'reviewer{index}'}, 'authorCanPushToRepository': True,
         'commit': {'oid': 'b' * 40, 'tree': {'oid': 'c' * 40}}}
        for index, state in enumerate(states)
    ]))
    return item


class ReviewReportTests(unittest.TestCase):
    def test_counts_and_only_affected_prs(self):
        value = report.collect('org/repo', lambda owner, name, cursor: page([pr(1, 1), pr(2, unresolved=2, draft=True), pr(3)], 3))
        self.assertEqual(value['coverage'], 'observed')
        self.assertEqual(value['openPullRequestsObserved'], 3)
        self.assertEqual(value['reviewRequestsObserved'], 1)
        self.assertEqual(value['unresolvedThreadsObserved'], 2)
        self.assertEqual([x['number'] for x in value['affectedPullRequests']], [1, 2])
        self.assertEqual(value['draftPullRequestsObserved'], 1)

    def test_pagination_and_changing_totals(self):
        def fetch(owner, name, cursor):
            return page([pr(1)], 2, True, 'next') if cursor is None else page([pr(2)], 3)
        value = report.collect('org/repo', fetch)
        self.assertEqual(value['coverage'], 'partial')
        self.assertIn('reported-count-mismatch', value['problems'])

    def test_nested_truncation_and_api_failure_are_partial(self):
        item = pr(1)
        item['reviewThreads'] = connection([{'isResolved': False}], total=101, more=True)
        value = report.collect('org/repo', lambda *args: page([item], 1))
        self.assertEqual(value['coverage'], 'partial')
        self.assertIn('nested-pagination-incomplete', value['problems'])
        self.assertTrue(value['affectedPullRequests'][0]['nestedIncomplete'])
        value = report.collect('org/repo', lambda *args: (_ for _ in ()).throw(RuntimeError()))
        self.assertEqual(value['coverage'], 'partial')
        self.assertIn('api-or-response-error', value['problems'])
        value = report.collect('org/repo', lambda *args: (_ for _ in ()).throw(OSError()))
        self.assertEqual(value['coverage'], 'partial')
        self.assertIn('api-or-response-error', value['problems'])

    def test_duplicate_pr_and_bad_cursor_are_partial(self):
        value = report.collect('org/repo', lambda *args: page([pr(1), pr(1)], 2))
        self.assertEqual(value['coverage'], 'partial')
        value = report.collect('org/repo', lambda *args: page([pr(1)], 2, True, None))
        self.assertIn('api-or-response-error', value['problems'])

    def test_budget_and_invalid_repository(self):
        value = report.collect('org/repo', lambda *args: page([pr(1)], 2, True, 'next'), max_pages=1)
        self.assertIn('page-budget-reached', value['problems'])
        with self.assertRaises(ValueError):
            report.collect('org/repo; touch unwanted', lambda *args: page([], 0))

    def test_reviewer_details_are_not_included_in_report(self):
        item = pr(1, requests=1)
        item['reviewRequests']['nodes'][0]['requestedReviewer']['login'] = 'private-example-name'
        value = report.collect('org/repo', lambda *args: page([item], 1))
        self.assertNotIn('private-example-name', json.dumps(value))

    def test_projects_only_current_native_request_and_decision_evidence(self):
        pending = pr(1, requests=1, decision='REVIEW_REQUIRED')
        pending['reviewRequests']['nodes'][0]['requestedReviewer']['__typename'] = 'Team'
        items = [pending, pr(2, decision='CHANGES_REQUESTED'),
                 pr(3, requests=1, decision='APPROVED'), pr(4, requests=1),
                 pr(5, requests=1, draft=True, decision='REVIEW_REQUIRED'),
                 pr(6, decision='REVIEW_REQUIRED')]
        value = report.collect('org/repo', lambda *args: page(items, len(items)))
        self.assertEqual(value['reviewLabelProposals'], [
            {'number': 1, 'labels': ['review-attention: required-review-missing',
                                      'review: pending', 'review-attention: awaiting-reviewer']},
            {'number': 2, 'labels': ['review-attention: awaiting-author']},
            {'number': 6, 'labels': ['review-attention: required-review-missing']},
        ])
        self.assertEqual([row['number'] for row in value['affectedPullRequests']], [1, 3, 4, 5])
        self.assertEqual(set(value['affectedPullRequests'][0]),
                         {'number', 'draft', 'requests', 'unresolvedThreadsObserved', 'nestedIncomplete'})

    def test_direct_parent_content_change_projects_rereview_and_stale_approval(self):
        item = review_history(pr(1, decision='CHANGES_REQUESTED'), 'CHANGES_REQUESTED', 'APPROVED')
        value = report.collect('org/repo', lambda *args: page([item], 1))
        self.assertEqual(value['reviewLabelProposals'], [
            {'number': 1, 'labels': ['review: re-review-required', 'review-attention: stale-approval']},
        ])

    def test_rereview_requires_every_effective_change_request_to_be_superseded(self):
        item = review_history(pr(1, decision='CHANGES_REQUESTED'), 'CHANGES_REQUESTED', 'CHANGES_REQUESTED')
        item['latestOpinionatedReviews']['nodes'][1]['commit'] = {'oid': 'a' * 40, 'tree': {'oid': 'd' * 40}}
        value = report.collect('org/repo', lambda *args: page([item], 1))
        self.assertEqual(value['reviewLabelProposals'], [{'number': 1, 'labels': ['review-attention: awaiting-author']}])

    def test_unknown_or_unchanged_review_lineage_never_qualifies(self):
        cases = {
            'dismissed': lambda item, review: review.update(state='DISMISSED'),
            'unknown-eligibility': lambda item, review: review.update(authorCanPushToRepository=None),
            'self-review': lambda item, review: review.update(author={'login': 'AUTHOR'}),
            'missing-commit': lambda item, review: review.update(commit=None),
            'unchanged-tree': lambda item, review: review['commit']['tree'].update(oid='d' * 40),
            'nonancestor-review': lambda item, review: review['commit'].update(oid='e' * 40),
            'head-drift': lambda item, review: item.update(headRefOid='e' * 40),
            'multiple-parents': lambda item, review: item['headRef']['target']['parents'].update(totalCount=2),
            'incomplete-history': lambda item, review: item['latestOpinionatedReviews']['pageInfo'].update(hasNextPage=True),
        }
        for case, update in cases.items():
            with self.subTest(case=case):
                item = review_history(pr(1, decision='APPROVED'), 'APPROVED')
                update(item, item['latestOpinionatedReviews']['nodes'][0])
                value = report.collect('org/repo', lambda *args: page([item], 1))
                self.assertEqual(value['reviewLabelProposals'], [])

    def test_native_automated_reviewer_request_is_recognized(self):
        item = pr(1, requests=1, decision='REVIEW_REQUIRED')
        item['reviewRequests']['nodes'][0]['requestedReviewer']['__typename'] = 'Bot'
        value = report.collect('org/repo', lambda *args: page([item], 1))
        self.assertIn('review-attention: awaiting-reviewer', value['reviewLabelProposals'][0]['labels'])

    def test_unsupported_reviewer_suppresses_request_proposals(self):
        item = pr(1, requests=1, decision='REVIEW_REQUIRED')
        item['reviewRequests']['nodes'][0]['requestedReviewer'] = None
        value = report.collect('org/repo', lambda *args: page([item], 1))
        self.assertEqual(value['reviewLabelProposals'], [])

    def test_incomplete_inventory_suppresses_proposals(self):
        items = [pr(1, requests=1, decision='REVIEW_REQUIRED')]
        value = report.collect('org/repo', lambda *args: page(items, 2))
        self.assertEqual(value['coverage'], 'partial')
        self.assertEqual(value['reviewLabelProposals'], [])


if __name__ == '__main__':
    unittest.main()
