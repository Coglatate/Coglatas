import subprocess
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import thread_attention_canary as module
import test_thread_attention_canary as threads
import test_request_attention_canary as requests
import request_attention_canary

class AdditionalDiagnosticTests(unittest.TestCase):
    def test_post_write_read_failure_for_both_canaries(self):
        for suite, method in ((threads, 'threads'), (requests, 'requests')):
            with self.subTest(module=suite.__name__):
                api = suite.FakeGitHub()
                original = getattr(api, method)
                def read(*args):
                    if api.writes:
                        raise RuntimeError('read unavailable')
                    return original(*args)
                setattr(api, method, read)
                receipts = []
                with self.assertRaises(RuntimeError):
                    suite.run(api, 5, suite.approved_registry(), True, receipts.append)
                self.assertEqual(api.writes, 1)
                self.assertEqual(receipts[-1]['phase'], 'post-write-read')
                self.assertEqual(receipts[-1]['event'], 'write-outcome-uncertain')

    def test_malformed_success_and_timeout_are_sanitized_without_chains(self):
        cases = [SimpleNamespace(returncode=0, stdout='secret invalid json', stderr=''),
                 subprocess.TimeoutExpired(cmd='secret command', timeout=1, output='secret output')]
        for result in cases:
            with self.subTest(result=type(result).__name__):
                effect = result if isinstance(result, Exception) else None
                with patch.object(module.subprocess, 'run', return_value=result, side_effect=effect) as call:
                    with self.assertRaises(RuntimeError) as caught:
                        module.GitHub().request(['test'], attempts=1)
                self.assertEqual(call.call_count, 1)
                self.assertNotIn('secret', str(caught.exception))
                self.assertIsNone(caught.exception.__cause__)
                self.assertIsNone(caught.exception.__context__)

    def test_both_post_receipts_allow_only_bounded_rejection_evidence(self):
        response = SimpleNamespace(
            returncode=1,
            stdout=('HTTP/2.0 403 Forbidden\r\n'
                    'X-GitHub-Request-Id: ABCD:1234:ABC123:AB12CD:1234ABCD\r\n'
                    'X-Accepted-GitHub-Permissions: issues=write; pull_requests=write, other=secret\r\n'
                    'X-RateLimit-Remaining: 0\r\nRetry-After: 30\r\nX-Other: secret\r\n\r\n'
                    '{"message":"secret body"}'),
            stderr='gh: Resource not accessible by integration (secret detail) (HTTP 403)\n',
        )
        for suite, api, method in (
            (threads, module.GitHub(), 'add'),
            (requests, request_attention_canary.RequestAPI(), 'add_request_attention'),
        ):
            with self.subTest(method=method):
                fake = suite.FakeGitHub()
                setattr(fake, method, getattr(api, method))
                receipts = []
                with patch.object(module.subprocess, 'run', return_value=response) as call:
                    with self.assertRaises(module.LabelPostFailure) as caught:
                        suite.run(fake, 5, suite.approved_registry(), True, receipts.append)
                call.assert_called_once()
                self.assertIn('--include', call.call_args.args[0])
                self.assertNotIn('secret', str(caught.exception))
                self.assertEqual(receipts[-1], {
                    'event': 'write-outcome-uncertain', 'number': 5, 'phase': 'post',
                    'postDiagnostics': {
                        'category': 'http-403', 'response': 'http-rejected',
                        'requestId': 'ABCD:1234:ABC123:AB12CD:1234ABCD',
                        'acceptedWritePermissions': ['issues', 'pull_requests'],
                        'rateLimitExhausted': True, 'retryAfterPresent': True,
                        'githubError': 'resource-not-accessible-by-integration',
                    },
                })

    def test_ambiguous_post_responses_remain_uncertain(self):
        cases = (
            (SimpleNamespace(returncode=1, stdout='', stderr='gh: Forbidden (HTTP 403)'),
             {'category': 'http-403', 'response': 'uncertain', 'githubError': 'forbidden'}),
            (SimpleNamespace(returncode=1, stdout='HTTP/2.0 503 Unavailable\n'
                             'X-GitHub-Request-Id: invalid secret\n\nsecret',
                             stderr='gh: unavailable (HTTP 503)'),
             {'category': 'http-503', 'response': 'uncertain'}),
            (SimpleNamespace(returncode=0, stdout='HTTP/2.0 200 OK\n\nsecret', stderr=''),
             {'category': 'transport-or-response', 'response': 'uncertain'}),
        )
        for response, expected in cases:
            with self.subTest(expected=expected), patch.object(module.subprocess, 'run', return_value=response) as call:
                with self.assertRaises(module.LabelPostFailure) as caught:
                    module.GitHub().post_label(5, module.LABEL)
                call.assert_called_once()
                self.assertEqual(caught.exception.diagnostics, expected)
                self.assertIsNone(caught.exception.__context__)

    def test_included_success_retains_json(self):
        response = SimpleNamespace(returncode=0, stdout='HTTP/2.0 200 OK\n\n[{"id":5}]', stderr='')
        with patch.object(module.subprocess, 'run', return_value=response) as call:
            self.assertEqual(module.GitHub().post_label(5, module.LABEL), [{'id': 5}])
        call.assert_called_once()

if __name__ == '__main__': unittest.main()
