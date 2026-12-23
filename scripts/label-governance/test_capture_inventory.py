import importlib.util
import json
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

spec = importlib.util.spec_from_file_location('capture_inventory', Path(__file__).with_name('capture-inventory.py'))
capture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(capture)
NEXT = 'https://api.github.com/repositories/123/issues?per_page=100&after=cursor'


def response(items, next_url=None, remaining='100'):
    link = f'Link: <{next_url}>; rel="next"\n' if next_url else ''
    return f'HTTP/2.0 200 OK\n{link}X-RateLimit-Remaining: {remaining}\n\n{json.dumps(items)}'


class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)

    def test_pagination_and_resume_after_interruption(self):
        calls = []
        def interrupted(url):
            calls.append(url)
            if len(calls) == 1:
                return response([{'number': 1}], NEXT)
            raise RuntimeError('offline')
        with self.assertRaises(RuntimeError):
            capture.capture(self.directory, 'org/repo', 123, 'issues', interrupted)
        checkpoint = capture.read_json(self.directory / 'issues-manifest.json')
        self.assertFalse(checkpoint['complete'])
        self.assertEqual(checkpoint['next'], NEXT)
        resumed = []
        def finish(url):
            resumed.append(url)
            return response([{'number': 2}])
        result = capture.capture(self.directory, 'org/repo', 123, 'issues', finish)
        self.assertEqual(resumed, [NEXT])
        self.assertTrue(result['complete'])
        self.assertEqual(sum(x['count'] for x in result['pages']), 2)

    def test_rate_limit_checkpoint_and_tamper_detection(self):
        with self.assertRaises(RuntimeError):
            capture.capture(self.directory, 'org/repo', 123, 'issues', lambda _: response([1], NEXT, '0'))
        (self.directory / 'issues-00001.json').write_text('[]')
        with self.assertRaises(ValueError):
            capture.capture(self.directory, 'org/repo', 123, 'issues', lambda _: response([]))

    def test_page_budget_leaves_a_resumable_checkpoint(self):
        with self.assertRaises(RuntimeError):
            capture.capture(self.directory, 'org/repo', 123, 'issues', lambda _: response([1], NEXT), max_pages=1)
        self.assertEqual(capture.read_json(self.directory / 'issues-manifest.json')['next'], NEXT)
        result = capture.capture(self.directory, 'org/repo', 123, 'issues', lambda _: response([2]), max_pages=1)
        self.assertTrue(result['complete'])

    def test_external_or_repeating_pagination_is_rejected(self):
        with self.assertRaises(ValueError):
            capture.capture(self.directory, 'org/repo', 123, 'issues', lambda _: response([], 'https://evil.example/x'))
        directory = self.directory / 'other'
        with self.assertRaises(ValueError):
            capture.capture(directory, 'org/repo', 123, 'issues', lambda url: response([], url))

    def test_separate_repository_cannot_resume_checkpoint(self):
        capture.capture(self.directory, 'org/repo', 123, 'labels', lambda _: response([]))
        with self.assertRaises(ValueError):
            capture.capture(self.directory, 'other/repo', 123, 'labels', lambda _: response([]))

    def test_response_must_be_complete_success_json(self):
        with self.assertRaises(ValueError):
            capture.response_parts('HTTP/2.0 200 OK\n\n{')
        with self.assertRaises(ValueError):
            capture.response_parts('HTTP/2.0 403 Forbidden\n\n{}')

    def test_timeout_is_retried_with_a_bound(self):
        timeout = capture.subprocess.TimeoutExpired('gh', 45)
        with patch.object(capture.subprocess, 'run', side_effect=timeout) as run, patch.object(capture.time, 'sleep'):
            with self.assertRaises(RuntimeError):
                capture.request('https://api.github.com/repos/org/repo/issues', attempts=2)
        self.assertEqual(run.call_count, 2)


if __name__ == '__main__':
    unittest.main()
