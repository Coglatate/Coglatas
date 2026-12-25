import subprocess
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import thread_attention_canary as module
import test_thread_attention_canary as threads
import test_request_attention_canary as requests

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

if __name__ == '__main__': unittest.main()
