import unittest
import subprocess
import json
import tempfile
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from provision_minimum import MINIMUM, REVIEW_ATTENTION, WORK_TYPES, REPOSITORY, REPOSITORY_ID, execute, gh, main, prepare


def registry():
    return {'status': 'active', 'namespacePolicies': {
        'example': {'color': 'ABCDEF', 'protected': False}},
        'labels': [{'name': name, 'namespace': 'example', 'description': name,
                    'lifecycle': 'active'} for name in sorted(MINIMUM)]}


class FakeGitHub:
    def __init__(self, labels=(), fail_after=None):
        self.labels = list(labels)
        self.fail_after = fail_after
        self.writes = 0

    def __call__(self, args):
        if args == ['gh', 'api', f'repos/{REPOSITORY}']:
            return {'id': REPOSITORY_ID, 'full_name': REPOSITORY}
        if '--method' not in args:
            return deepcopy(self.labels)
        if self.writes == self.fail_after:
            raise RuntimeError('permission denied')
        fields = dict(value.split('=', 1) for value in args if '=' in value and not value.startswith('repos/'))
        self.labels.append(fields)
        self.writes += 1
        return fields


class ProvisionTests(unittest.TestCase):
    def test_work_types_require_activation_and_fresh_exact_group_approval(self):
        reg = registry()
        reg['labels'] = [{'name': name, 'namespace': 'example', 'description': name,
                          'lifecycle': 'proposed'} for name in sorted(WORK_TYPES)]
        api = FakeGitHub()
        plan = prepare(reg, {'entries': []}, api, WORK_TYPES)
        self.assertEqual(plan['selected_labels'], sorted(WORK_TYPES))
        with self.assertRaises(ValueError):
            execute(reg, {'entries': []}, api, plan, plan['plan_sha256'], 2, lambda _: None, WORK_TYPES)
        self.assertEqual(api.writes, 0)
        for label in reg['labels']:
            label['lifecycle'] = 'active'
        with self.assertRaises(ValueError):
            execute(reg, {'entries': []}, api, plan, plan['plan_sha256'], 2, lambda _: None, WORK_TYPES)
        fresh = prepare(reg, {'entries': []}, api, WORK_TYPES)
        self.assertTrue(execute(reg, {'entries': []}, api, fresh, fresh['plan_sha256'], 2, lambda _: None, WORK_TYPES)['complete'])
        self.assertEqual(api.writes, 2)

    def test_review_attention_requires_active_registry_and_exact_group_plan(self):
        reg = registry()
        reg['labels'] = [{'name': name, 'namespace': 'example', 'description': name,
                          'lifecycle': 'proposed'} for name in sorted(REVIEW_ATTENTION)]
        api = FakeGitHub()
        plan = prepare(reg, {'entries': []}, api, REVIEW_ATTENTION)
        self.assertEqual(plan['selected_labels'], sorted(REVIEW_ATTENTION))
        with self.assertRaises(ValueError):
            execute(reg, {'entries': []}, api, plan, plan['plan_sha256'], 2, lambda _: None, REVIEW_ATTENTION)
        for label in reg['labels']:
            label['lifecycle'] = 'active'
        with self.assertRaises(ValueError):
            execute(reg, {'entries': []}, api, plan, plan['plan_sha256'], 2, lambda _: None, REVIEW_ATTENTION)
        fresh = prepare(reg, {'entries': []}, api, REVIEW_ATTENTION)
        result = execute(reg, {'entries': []}, api, fresh, fresh['plan_sha256'], 2, lambda _: None, REVIEW_ATTENTION)
        self.assertTrue(result['complete'])
        self.assertEqual(api.writes, 2)

    def apply(self, reg, api, budget=3, plan=None, approved=None, receipts=None):
        plan = plan or prepare(reg, {'entries': []}, api)
        receipts = receipts if receipts is not None else []
        return execute(reg, {'entries': []}, api, plan, approved or plan['plan_sha256'], budget, receipts.append)

    def test_dry_run_and_activation_gate(self):
        reg = registry()
        reg['status'] = 'proposed'
        api = FakeGitHub()
        plan = prepare(reg, {'entries': []}, api)
        self.assertFalse(plan['executable'])
        with self.assertRaises(ValueError):
            self.apply(reg, api, plan=plan)
        self.assertEqual(api.writes, 0)

    def test_apply_verify_and_repeat(self):
        api = FakeGitHub()
        first = self.apply(registry(), api)
        self.assertEqual([x['result'] for x in first['receipts']], ['created-and-verified'] * 3)
        second = self.apply(registry(), api)
        self.assertEqual(api.writes, 3)
        self.assertEqual(second['receipts'], [])
        self.assertTrue(second['complete'])

    def test_conflict_stops_before_any_write(self):
        name = sorted(MINIMUM)[0]
        api = FakeGitHub([{'name': name, 'color': '000000', 'description': name}])
        with self.assertRaises(ValueError):
            self.apply(registry(), api)
        self.assertEqual(api.writes, 0)

    def test_partial_failure_keeps_receipts(self):
        api = FakeGitHub(fail_after=1)
        result = self.apply(registry(), api)
        self.assertFalse(result['complete'])
        self.assertEqual([x['result'] for x in result['receipts']], ['created-and-verified', 'write-outcome-uncertain'])

    def test_wrong_approval_or_changed_inventory_stops_before_write(self):
        api = FakeGitHub()
        plan = prepare(registry(), {'entries': []}, api)
        with self.assertRaises(ValueError):
            self.apply(registry(), api, plan=plan, approved='incorrect')
        api.labels.append({'name': sorted(MINIMUM)[0], 'color': 'ABCDEF', 'description': sorted(MINIMUM)[0]})
        with self.assertRaises(ValueError):
            self.apply(registry(), api, plan=plan)
        self.assertEqual(api.writes, 0)

    def test_metadata_conflict_after_plan_stops_before_write(self):
        api = FakeGitHub()
        plan = prepare(registry(), {'entries': []}, api)
        calls = 0
        def racing_api(args):
            nonlocal calls
            if args[-1].startswith('repos/') and '/labels?' in args[-1]:
                calls += 1
                if calls == 2:
                    api.labels.append({'name': sorted(MINIMUM)[0], 'color': '000000', 'description': 'conflict'})
            return api(args)
        events = []
        result = execute(registry(), {'entries': []}, racing_api, plan, plan['plan_sha256'], 3, events.append)
        self.assertFalse(result['complete'])
        self.assertEqual(api.writes, 0)
        self.assertEqual(events[-1]['result'], 'failed-before-write')

    def test_budget_is_bounded_and_receipt_is_emitted_before_write(self):
        api = FakeGitHub()
        events = []
        result = self.apply(registry(), api, budget=1, receipts=events)
        self.assertFalse(result['complete'])
        self.assertEqual(api.writes, 1)
        self.assertEqual([event['event'] for event in events], ['start', 'write-started', 'label', 'partial'])

    def test_invalid_budget_and_repository_mismatch_fail_closed(self):
        api = FakeGitHub()
        with self.assertRaises(ValueError):
            self.apply(registry(), api, budget=0)
        def wrong_repo(args):
            if args == ['gh', 'api', f'repos/{REPOSITORY}']:
                return {'id': 999, 'full_name': REPOSITORY}
            return api(args)
        with self.assertRaises(ValueError):
            prepare(registry(), {'entries': []}, wrong_repo)

    def test_timeout_after_create_records_uncertain_without_retry(self):
        api = FakeGitHub()
        def timed_out(args):
            if '--method' in args:
                api(args)
                raise subprocess.TimeoutExpired('gh', 60)
            return api(args)
        plan = prepare(registry(), {'entries': []}, timed_out)
        events = []
        result = execute(registry(), {'entries': []}, timed_out, plan, plan['plan_sha256'], 3, events.append)
        self.assertFalse(result['complete'])
        self.assertEqual(api.writes, 1)
        self.assertEqual(events[-1]['result'], 'write-outcome-uncertain')

    def test_receipt_failure_prevents_write(self):
        api = FakeGitHub()
        plan = prepare(registry(), {'entries': []}, api)
        def no_receipt(entry):
            raise OSError('receipt storage unavailable')
        with self.assertRaises(OSError):
            execute(registry(), {'entries': []}, api, plan, plan['plan_sha256'], 1, no_receipt)
        self.assertEqual(api.writes, 0)

    @patch('provision_minimum.time.sleep')
    @patch('provision_minimum.subprocess.run')
    def test_failed_reads_retry_but_post_is_never_retried(self, run, sleep):
        run.return_value.returncode = 1
        with self.assertRaises(RuntimeError):
            gh(['gh', 'api', 'repos/example/repo'])
        self.assertEqual(run.call_count, 3)
        run.reset_mock()
        with self.assertRaises(RuntimeError):
            gh(['gh', 'api', '--method', 'POST', 'repos/example/repo/labels'])
        self.assertEqual(run.call_count, 1)

    @patch('provision_minimum.subprocess.run')
    def test_api_response_is_decoded_as_utf8(self, run):
        run.return_value.returncode = 0
        run.return_value.stdout = '{"description":"日本語"}'
        self.assertEqual(gh(['gh', 'api', 'repos/example/repo'])['description'], '日本語')
        self.assertEqual(run.call_args.kwargs['encoding'], 'utf-8')

    def test_apply_persists_exclusive_receipts_before_and_after_write(self):
        api = FakeGitHub()
        plan = prepare(registry(), {'entries': []}, api)
        with tempfile.TemporaryDirectory() as tmp:
            plan_file = Path(tmp) / 'plan.json'
            receipt_file = Path(tmp) / 'receipt.jsonl'
            plan_file.write_text(json.dumps(plan), encoding='utf-8')
            arguments = ['provision_minimum.py', '--apply', '--plan-file', str(plan_file),
                         '--approve-plan', plan['plan_sha256'], '--max-create', '1', '--receipt-file', str(receipt_file)]
            def read_fixture(path):
                return registry() if path.name == 'registry.json' else {'entries': []}
            with patch('provision_minimum.sys.argv', arguments), patch('provision_minimum.gh', api), \
                 patch('provision_minimum.read_json', side_effect=read_fixture), \
                 patch('provision_minimum.validate', return_value=[]), \
                 patch('provision_minimum.json.dump'), patch('builtins.print'):
                self.assertEqual(main(), 1)  # One-label budget leaves an explicit partial result.
                events = [json.loads(line) for line in receipt_file.read_text(encoding='utf-8').splitlines()]
                self.assertEqual([event['event'] for event in events], ['start', 'write-started', 'label', 'partial'])
                self.assertTrue(all(event['recordedAtUtc'] for event in events))
                self.assertEqual(api.writes, 1)
                self.assertEqual(main(), 1)  # Existing receipt is never overwritten.
                self.assertEqual(api.writes, 1)


if __name__ == '__main__':
    unittest.main()
