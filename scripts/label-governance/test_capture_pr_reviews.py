import importlib.util
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('review_capture', Path(__file__).with_name('capture-pr-reviews.py'))
reviews = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reviews)


def connection(count=0, observed=0, more=False):
    return {'totalCount': count, 'pageInfo': {'hasNextPage': more}, 'nodes': [{} for _ in range(observed)]}


def pr(number, *, partial=False):
    return {'number': number, 'reviews': connection(2 if partial else 1, 1, partial),
            'reviewRequests': connection(), 'reviewThreads': connection()}


def response(nodes, more=False, cursor=None):
    return {'data': {'rateLimit': {'remaining': 900}, 'repository': {'nameWithOwner': 'org/repo',
            'pullRequests': {'totalCount': 2, 'pageInfo': {'hasNextPage': more, 'endCursor': cursor}, 'nodes': nodes}}}}


class ReviewCaptureTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)

    def test_resume_and_nested_coverage(self):
        def first(owner, name, cursor):
            if cursor is None:
                return response([pr(1)], True, 'next')
            raise RuntimeError('interrupted')
        with self.assertRaises(RuntimeError):
            reviews.capture(self.directory, 'org/repo', first)
        calls = []
        def second(owner, name, cursor):
            calls.append(cursor)
            return response([pr(2, partial=True)])
        manifest = reviews.capture(self.directory, 'org/repo', second)
        self.assertEqual(calls, ['next'])
        summary = reviews.summarize(self.directory, manifest)
        self.assertTrue(summary['outerPaginationComplete'])
        self.assertEqual(summary['observedPullRequests'], 2)
        self.assertTrue(summary['reportedCountMatches'])
        self.assertEqual(summary['queriedConnectionsStatus'], 'partial')
        self.assertEqual(summary['nestedConnectionsIncomplete'][0]['number'], 2)

    def test_wrong_repository_and_repeated_cursor_are_rejected(self):
        wrong = response([])
        wrong['data']['repository']['nameWithOwner'] = 'other/repo'
        with self.assertRaises(ValueError):
            reviews.capture(self.directory, 'org/repo', lambda *args: wrong)
        with self.assertRaises(ValueError):
            reviews.capture(self.directory, 'org/repo', lambda owner, name, cursor: response([], True, 'loop') if cursor else response([], True, 'loop'))

    def test_duplicate_prs_and_modified_pages_fail(self):
        manifest = reviews.capture(self.directory, 'org/repo', lambda *args: response([pr(1), pr(1)]))
        with self.assertRaises(ValueError):
            reviews.summarize(self.directory, manifest)
        (self.directory / 'pr-reviews-00001.json').write_text('{}')
        with self.assertRaises(ValueError):
            reviews.capture(self.directory, 'org/repo', lambda *args: response([]))

    def test_page_budget_is_resumable(self):
        with self.assertRaises(RuntimeError):
            reviews.capture(self.directory, 'org/repo', lambda *args: response([pr(1)], True, 'next'), max_pages=1)
        manifest = reviews.capture(self.directory, 'org/repo', lambda *args: response([pr(2)]), max_pages=1)
        self.assertTrue(manifest['complete'])

    def test_changed_query_cannot_resume(self):
        reviews.capture(self.directory, 'org/repo', lambda *args: response([]))
        original = reviews.QUERY
        try:
            reviews.QUERY = original + ' '
            with self.assertRaises(ValueError):
                reviews.capture(self.directory, 'org/repo', lambda *args: response([]))
        finally:
            reviews.QUERY = original


if __name__ == '__main__':
    unittest.main()
