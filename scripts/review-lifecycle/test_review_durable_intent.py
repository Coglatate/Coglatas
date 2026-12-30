import unittest
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from pathlib import Path

from review_durable_intent import apply, plan
from test_thread_attention_canary import FakeGitHub as ThreadAPI, approved_registry as thread_registry
from test_request_attention_canary import FakeGitHub as RequestAPI, approved_registry as request_registry

NOW = datetime(2026, 12, 25, 2, 0, tzinfo=timezone.utc)
ENV = {'GITHUB_REPOSITORY': 'Coglatate/Coglatas', 'GITHUB_SHA': 'a' * 40,
       'GITHUB_RUN_ID': '42', 'GITHUB_RUN_ATTEMPT': '1'}


def registry():
    result, request = thread_registry(), request_registry()
    entry = next(item for item in request['labels'] if item['name'] == 'review-attention: outstanding-request')
    result['labels'] = [entry if item['name'] == entry['name'] else item for item in result['labels']]
    return result


class DurableAttentionIntentTests(unittest.TestCase):
    def test_scheduled_reconciliation_cannot_enter_apply_even_if_enabled(self):
        workflow = (Path(__file__).resolve().parents[2] / '.github/workflows/review-attention-reconciliation.yml').read_text(encoding='utf-8')
        apply_job = workflow.split('\n  apply:\n', 1)[1]
        condition = next(line.strip() for line in apply_job.splitlines() if line.strip().startswith('if:'))
        self.assertEqual(condition, "if: needs.select.outputs.count != '0' && needs.select.outputs.active != '0' && vars.REVIEW_RECONCILIATION_ENABLED == 'true' && github.event_name == 'workflow_dispatch' && inputs.mode == 'apply'")

    def setUp(self):
        self.thread_api, self.request_api = ThreadAPI(), RequestAPI()
        self.reg = registry()
        self.apis = {'threads': self.thread_api, 'requests': self.request_api}
        self.events = []
        self.intent = plan(5, self.reg, ENV, apis=self.apis, now=NOW)

    def execute(self, intent=None, env=None, registry_value=None, emit=None):
        with patch.dict('os.environ', ENV):
            return apply(intent or self.intent, registry_value or self.reg, env or ENV,
                         emit or self.events.append, api=self.thread_api,
                         revision_check=lambda _api, _sha: None, now=NOW)

    def test_full_evidence_is_bound_and_only_one_label_is_written(self):
        self.assertEqual(self.intent['candidate']['kind'], 'threads')
        self.assertEqual(len(self.intent['candidate']['snapshot']['threads']), 2)
        result = self.execute()
        self.assertEqual(result['status'], 'write-accepted-and-observed')
        self.assertEqual(self.thread_api.writes, 1)
        self.assertEqual(self.request_api.writes, 0)
        self.assertEqual(self.events[0]['event'], 'before-write')

    def test_uncertain_prs_can_be_observed_but_cannot_apply(self):
        for number, kind in ((1399, 'threads'), (2596, 'requests'), (3647, 'requests'), (3647, 'threads')):
            with self.subTest(number=number, kind=kind):
                intent = plan(number, self.reg, ENV, kinds=(kind,), apis=self.apis, now=NOW)
                self.assertEqual(intent['candidate']['kind'], kind)
                with self.assertRaisesRegex(ValueError, 'write quarantined'):
                    self.execute(intent=intent)
        self.assertEqual(self.thread_api.writes, 0)
        self.assertEqual(self.request_api.writes, 0)
        self.assertEqual(self.events, [])

    def test_tampered_intent_stale_run_and_changed_registry_fail_before_write(self):
        tampered = deepcopy(self.intent)
        tampered['candidate']['snapshot']['head'] = 'other'
        with self.assertRaises(ValueError):
            self.execute(intent=tampered)
        with self.assertRaises(ValueError):
            self.execute(env={**ENV, 'GITHUB_RUN_ATTEMPT': '2'})
        changed = deepcopy(self.reg)
        changed['status'] = 'proposed'
        with self.assertRaises(ValueError):
            self.execute(registry_value=changed)
        with self.assertRaises(ValueError):
            apply(self.intent, self.reg, ENV, self.events.append, api=self.thread_api,
                  revision_check=lambda _api, _sha: None, now=NOW + timedelta(minutes=6))
        self.assertEqual(self.thread_api.writes, 0)

    def test_changed_threads_or_labels_fail_before_write(self):
        self.thread_api.nodes[0]['isResolved'] = True
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.thread_api.writes, 0)
        self.thread_api.nodes[0]['isResolved'] = False
        self.thread_api.current.append({'name': 'new-manual'})
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.thread_api.writes, 0)

    def test_callback_and_revision_failure_prevent_write(self):
        def fail(_entry):
            raise OSError('receipt stream unavailable')
        with self.assertRaises(OSError):
            self.execute(emit=fail)
        with self.assertRaises(ValueError):
            apply(self.intent, self.reg, ENV, self.events.append, api=self.thread_api,
                  revision_check=lambda _api, _sha: (_ for _ in ()).throw(ValueError('main moved')), now=NOW)
        self.assertEqual(self.thread_api.writes, 0)

    def test_registry_change_at_write_boundary_prevents_write(self):
        changed = deepcopy(self.reg)
        changed['status'] = 'proposed'
        with patch.dict('os.environ', ENV), self.assertRaises(ValueError):
            apply(self.intent, self.reg, ENV, self.events.append, api=self.thread_api,
                  revision_check=lambda _api, _sha: None, registry_loader=lambda: changed, now=NOW)
        self.assertEqual(self.thread_api.writes, 0)

    def test_uncertain_write_is_reported_and_not_retried(self):
        self.thread_api.fail_write = True
        with self.assertRaises(RuntimeError):
            self.execute()
        self.assertEqual(self.thread_api.writes, 1)
        self.assertEqual(self.events[-1]['event'], 'write-outcome-uncertain')

    def test_individual_and_team_request_intent_uses_authoritative_ids(self):
        intent = plan(5, self.reg, ENV, kinds=('requests',), apis=self.apis, now=NOW)
        self.assertEqual(len(intent['candidate']['snapshot']['requests']), 2)
        with patch.dict('os.environ', ENV):
            result = apply(intent, self.reg, ENV, self.events.append, api=self.request_api,
                           revision_check=lambda _api, _sha: None, now=NOW)
        self.assertEqual(result['status'], 'write-accepted-and-observed')
        self.assertEqual(self.request_api.writes, 1)

    def test_inactive_registry_blocks_the_write_plan(self):
        reg = deepcopy(self.reg)
        reg['status'] = 'proposed'
        with self.assertRaises(ValueError):
            plan(5, reg, ENV, apis=self.apis, now=NOW)
        self.assertEqual(self.thread_api.writes, 0)

    def test_rerun_cannot_prepare_or_apply_a_new_intent(self):
        rerun = {**ENV, 'GITHUB_RUN_ATTEMPT': '2'}
        with self.assertRaises(ValueError):
            plan(5, self.reg, rerun, apis=self.apis, now=NOW)
        with self.assertRaises(ValueError):
            self.execute(env=rerun)
        self.assertEqual(self.thread_api.writes, 0)


if __name__ == '__main__':
    unittest.main()
