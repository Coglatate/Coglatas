import re
import unittest
from pathlib import Path


class CanaryAdmissionTests(unittest.TestCase):
    def test_write_job_has_exact_scope_attempt_and_quarantine_guards(self):
        workflow = (Path(__file__).resolve().parents[2] / '.github/workflows/review-thread-canary.yml').read_text(encoding='utf-8')
        apply = workflow.split('\n  apply:\n', 1)[1]
        condition = re.search(r'^    if: (.+)$', apply, re.MULTILINE).group(1)
        required = ["github.ref == 'refs/heads/main'", "inputs.mode == 'apply'",
                    "needs.plan.outputs.status == 'planned'", "vars.REVIEW_THREAD_CANARY_ENABLED == 'true'",
                    'github.run_attempt == 1', "vars.REVIEW_THREAD_CANARY_TARGET_NUMBER != ''",
                    'inputs.pr_number == vars.REVIEW_THREAD_CANARY_TARGET_NUMBER',
                    "vars.REVIEW_THREAD_CANARY_TARGET_KIND != ''",
                    'inputs.attention == vars.REVIEW_THREAD_CANARY_TARGET_KIND',
                    "inputs.pr_number != '1399'", "inputs.pr_number != '2596'"]
        self.assertEqual(condition.split(' && '), required)
        plan = workflow.split('\n  apply:\n', 1)[0]
        self.assertNotIn('REVIEW_THREAD_CANARY_TARGET_NUMBER', plan)
        self.assertIn('Retain write-ahead intent before mutation', apply)


if __name__ == '__main__':
    unittest.main()
