import re
import unittest
from pathlib import Path
from review_durable_intent import validate_canary_head


class CanaryAdmissionTests(unittest.TestCase):
    def test_write_job_has_exact_scope_attempt_and_quarantine_guards(self):
        workflow = (Path(__file__).resolve().parents[2] / '.github/workflows/review-thread-canary.yml').read_text(encoding='utf-8')
        apply = workflow.split('\n  apply:\n', 1)[1]
        condition = re.search(r'^    if: (.+)$', apply, re.MULTILINE).group(1)
        required = ["github.ref == 'refs/heads/main'", "inputs.mode == 'apply'", "inputs.expected_head != ''",
                    "vars.REVIEW_THREAD_CANARY_TARGET_HEAD != ''", 'inputs.expected_head == vars.REVIEW_THREAD_CANARY_TARGET_HEAD',
                    "needs.plan.outputs.status == 'planned'", "vars.REVIEW_THREAD_CANARY_ENABLED == 'true'",
                    'github.run_attempt == 1', "vars.REVIEW_THREAD_CANARY_TARGET_NUMBER != ''",
                    'inputs.pr_number == vars.REVIEW_THREAD_CANARY_TARGET_NUMBER',
                    "vars.REVIEW_THREAD_CANARY_TARGET_KIND != ''",
                    'inputs.attention == vars.REVIEW_THREAD_CANARY_TARGET_KIND',
                    "inputs.pr_number != '1399'", "inputs.pr_number != '2596'", "inputs.pr_number != '3647'"]
        self.assertEqual(condition.split(' && '), required)
        plan = workflow.split('\n  apply:\n', 1)[0]
        self.assertNotIn('REVIEW_THREAD_CANARY_TARGET_NUMBER', plan)
        self.assertIn('Retain write-ahead intent before mutation', apply)
        self.assertEqual(apply.count('--expected-head "$EXPECTED_HEAD"'), 2)
        self.assertEqual(apply.count('[[ "$EXPECTED_HEAD" =~ ^[0-9a-f]{40}$ ]]'), 2)

    def test_head_kind_and_additive_action_are_bound(self):
        head = 'a' * 40
        intent = {'candidate': {'kind': 'threads', 'action': 'add', 'snapshot': {'head': head}}}
        validate_canary_head(intent, head, 'threads')
        for changed, expected, kind in ((intent, 'b' * 40, 'threads'), (intent, head, 'requests'),
                                        ({'candidate': None}, head, 'threads'),
                                        ({'candidate': {'kind': 'threads', 'action': 'remove', 'snapshot': {'head': head}}}, head, 'threads'),
                                        (intent, 'A' * 40, 'threads')):
            with self.assertRaises(ValueError):
                validate_canary_head(changed, expected, kind)


if __name__ == '__main__':
    unittest.main()
