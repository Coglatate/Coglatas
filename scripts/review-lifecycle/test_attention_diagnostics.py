import unittest
from types import SimpleNamespace
from unittest.mock import patch
import thread_attention_canary as module

class DiagnosticTests(unittest.TestCase):
    def test_http_category_is_sanitized(self):
        response = SimpleNamespace(returncode=1, stdout='', stderr='secret-token HTTP 403 private-content')
        with patch.object(module.subprocess, 'run', return_value=response):
            with self.assertRaises(RuntimeError) as result:
                module.GitHub().request(['test'], attempts=1)
        self.assertIn('http-403', str(result.exception))
        self.assertNotIn('secret-token', str(result.exception))
        self.assertNotIn('private-content', str(result.exception))

if __name__ == '__main__': unittest.main()
