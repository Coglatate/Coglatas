import unittest
from unittest.mock import patch
from types import SimpleNamespace
import review_permission_diagnostic as diagnostic
from review_permission_diagnostic import summarize, REPOSITORY_ID

class DiagnosticTests(unittest.TestCase):
    def test_only_fixed_keys_and_values_are_retained(self):
        result = summarize({'repositories': [{'id': REPOSITORY_ID, 'permissions': {
            'pull': True, 'issues': 'write', 'secret': 'sensitive', 'push': 'sensitive'}}]})
        self.assertEqual(result, {'status': 'observed', 'permissions': {'issues': 'write', 'pull': True}})
    def test_main_uses_one_get_and_does_not_print_raw_response(self):
        response = SimpleNamespace(stdout='{"repositories":[{"id":1261244608,"permissions":{"pull":true,"secret":"private"}}]}')
        with patch.object(diagnostic.subprocess, 'run', return_value=response) as run, patch('builtins.print') as emit:
            diagnostic.main()
        self.assertEqual(run.call_args.args[0], ['gh', 'api', '--method', 'GET', '/installation/repositories?per_page=100'])
        self.assertNotIn('private', str(emit.call_args))

    def test_failed_command_does_not_print_exception_or_stderr(self):
        with patch.object(diagnostic.subprocess, 'run', side_effect=OSError('private token')), patch('builtins.print') as emit:
            diagnostic.main()
        self.assertNotIn('private', str(emit.call_args))
    def test_missing_permissions_are_unknown(self):
        self.assertEqual(summarize({'repositories': [{'id': REPOSITORY_ID}]})['status'], 'permission-metadata-unavailable')
    def test_wrong_or_duplicate_identity_rejected(self):
        for repos in ([], [{'id': 1}], [{'id': REPOSITORY_ID}, {'id': REPOSITORY_ID}]):
            with self.assertRaises(ValueError): summarize({'repositories': repos})

if __name__ == '__main__': unittest.main()

