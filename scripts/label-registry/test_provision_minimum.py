import unittest
import io
import subprocess
import json
import tempfile
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from provision_minimum import (MANUAL_CONTROLS, MINIMUM, REVIEW_ATTENTION, WORK_TYPES, REPOSITORY, REPOSITORY_ID,
                               execute, gh, main, prepare, read_selection, selected_names)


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
    def selected_registry(self):
        return {'status': 'active', 'namespacePolicies': {
            'type': {'color': 'ABCDEF', 'protected': False},
            'control': {'color': '000000', 'protected': True}},
            'labels': [{'name': 'type: bug', 'namespace': 'type', 'description': 'Bug', 'lifecycle': 'active'},
                       {'name': 'type: feature', 'namespace': 'type', 'description': 'Feature', 'lifecycle': 'active'},
                       {'name': 'control: stop', 'namespace': 'control', 'description': 'Stop', 'lifecycle': 'active'}]}

    def test_explicit_group_binds_names_registry_and_current_inventory(self):
        reg, api = self.selected_registry(), FakeGitHub()
        names = selected_names(['type: bug', 'type: feature'])
        plan = prepare(reg, {'entries': []}, api, names, explicit=True)
        self.assertEqual(plan['selected_labels'], ['type: bug', 'type: feature'])
        self.assertEqual(plan['selection_mode'], 'explicit-canonical-labels')
        self.assertEqual(plan, prepare(reg, {'entries': []}, api,
                                       selected_names(['type: feature', 'type: bug']), explicit=True))
        with self.assertRaises(ValueError):
            execute(reg, {'entries': []}, api, plan, plan['plan_sha256'], 2, lambda _: None,
                    selected_names(['type: bug']), explicit=True)
        changed = deepcopy(reg)
        changed['labels'][0]['description'] = 'Changed'
        with self.assertRaises(ValueError):
            execute(changed, {'entries': []}, api, plan, plan['plan_sha256'], 2, lambda _: None, names, explicit=True)
        self.assertEqual(api.writes, 0)
        events = []
        self.assertTrue(execute(reg, {'entries': []}, api, plan, plan['plan_sha256'], 2,
                                events.append, names, explicit=True)['complete'])
        self.assertEqual(api.writes, 2)
        self.assertEqual([event['event'] for event in events],
                         ['start', 'write-started', 'label', 'write-started', 'label', 'complete'])
        fresh = prepare(reg, {'entries': []}, api, names, explicit=True)
        self.assertTrue(execute(reg, {'entries': []}, api, fresh, fresh['plan_sha256'], 2,
                                lambda _: None, names, explicit=True)['complete'])
        self.assertEqual(api.writes, 2)

    def test_explicit_selection_rejects_invalid_unknown_protected_or_noncanonical_names(self):
        for value in ([], ['type: bug', 'TYPE: BUG'], ['type: bug'] * 2,
                      [f'type: label-{index}' for index in range(51)], [None], 'type: bug'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                selected_names(value)
        reg, api = self.selected_registry(), FakeGitHub()
        for names in (['type: missing'], ['control: stop'], ['Type: bug']):
            with self.subTest(names=names), self.assertRaises(ValueError):
                prepare(reg, {'entries': []}, api, selected_names(names), explicit=True)
        invalid = deepcopy(reg)
        invalid['labels'][0]['namespace'] = 'control'
        with self.assertRaises(ValueError):
            prepare(invalid, {'entries': []}, api, selected_names(['type: bug']), explicit=True)
        self.assertEqual(api.writes, 0)

    @patch('provision_minimum.trusted_revision', return_value='a' * 40)
    def test_manual_control_creation_requires_activation_and_preserves_legacy_metadata(self, revision):
        reg, api = self.selected_registry(), FakeGitHub([
            {'name': 'Do-Not-Merge', 'color': 'B60205', 'description': 'Existing selector'},
        ])
        legacy = deepcopy(api.labels[0])
        reg['namespacePolicies']['control'].update(manualAssignable=True, autoAssignable=False)
        controls = [{'name': name, 'namespace': 'control', 'description': name,
                     'lifecycle': 'proposed'} for name in sorted(MANUAL_CONTROLS)]
        reg['labels'].extend(controls)
        dispositions = {'entries': [{'name': legacy['name']}]}
        proposal = prepare(reg, dispositions, api, MANUAL_CONTROLS)
        self.assertEqual(proposal['main_sha'], 'a' * 40)
        self.assertEqual(proposal['selection_mode'], 'manual-controls')
        with self.assertRaisesRegex(ValueError, 'active selected labels'):
            execute(reg, dispositions, api, proposal, proposal['plan_sha256'], 3, lambda _: None,
                    MANUAL_CONTROLS)
        with self.assertRaisesRegex(ValueError, 'protected or unknown'):
            prepare(reg, dispositions, api, MANUAL_CONTROLS, explicit=True)
        for control in controls:
            control['lifecycle'] = 'active'
        plan = prepare(reg, dispositions, api, MANUAL_CONTROLS)
        with self.assertRaisesRegex(ValueError, 'approved plan'):
            execute(reg, dispositions, api, proposal, proposal['plan_sha256'], 3, lambda _: None,
                    MANUAL_CONTROLS)
        revision.side_effect = ['a' * 40, 'b' * 40]
        outcome = execute(reg, dispositions, api, plan, plan['plan_sha256'], 3, lambda _: None,
                          MANUAL_CONTROLS)
        self.assertEqual(outcome['receipts'][0]['result'], 'failed-before-write')
        self.assertEqual(api.writes, 0)
        revision.side_effect = None
        outcome = execute(reg, dispositions, api, plan, plan['plan_sha256'], 3, lambda _: None,
                          MANUAL_CONTROLS)
        self.assertTrue(outcome['complete'])
        self.assertEqual(api.writes, 3)
        self.assertEqual(api.labels[0], legacy)

    def test_manual_control_group_rejects_automation_ownership(self):
        reg = self.selected_registry()
        reg['namespacePolicies']['control'].update(manualAssignable=True, autoAssignable=False)
        reg['labels'].extend({'name': name, 'namespace': 'control', 'description': name,
                              'lifecycle': 'proposed'} for name in MANUAL_CONTROLS)
        reg['labels'][-1]['automationOwner'] = 'unexpected'
        with self.assertRaisesRegex(ValueError, 'manual-only definitions'):
            prepare(reg, {'entries': []}, FakeGitHub(), MANUAL_CONTROLS)

    def test_selection_file_byte_and_encoding_bounds(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'selection.json'
            path.write_bytes(b' ' * (16 * 1024 + 1))
            with self.assertRaises(ValueError):
                read_selection(path)
            path.write_bytes(b'\xff')
            with self.assertRaises(ValueError):
                read_selection(path)

    def test_explicit_apply_requires_active_unprotected_definitions_and_receipt(self):
        reg, api = self.selected_registry(), FakeGitHub()
        names = selected_names(['type: bug'])
        plan = prepare(reg, {'entries': []}, api, names, explicit=True)
        inactive = deepcopy(reg)
        inactive['labels'][0]['lifecycle'] = 'proposed'
        with self.assertRaises(ValueError):
            execute(inactive, {'entries': []}, api, plan, plan['plan_sha256'], 1, lambda _: None, names, explicit=True)
        protected = deepcopy(reg)
        protected['namespacePolicies']['type']['protected'] = True
        with self.assertRaises(ValueError):
            execute(protected, {'entries': []}, api, plan, plan['plan_sha256'], 1, lambda _: None, names, explicit=True)
        with self.assertRaises(ValueError):
            execute(reg, {'entries': []}, api, plan, plan['plan_sha256'], 1, None, names, explicit=True)
        def fail_before_write(event):
            if event['event'] == 'write-started':
                raise OSError('receipt unavailable')
        result = execute(reg, {'entries': []}, api, plan, plan['plan_sha256'], 1, fail_before_write, names, explicit=True)
        self.assertFalse(result['complete'])
        self.assertEqual(api.writes, 0)

    def test_explicit_group_rejects_live_case_and_metadata_conflicts(self):
        reg = self.selected_registry()
        names = selected_names(['type: bug'])
        for existing in ([{'name': 'Type: bug', 'color': 'ABCDEF', 'description': 'Bug'}],
                         [{'name': 'type: bug', 'color': '000000', 'description': 'Bug'}]):
            api = FakeGitHub(existing)
            with self.assertRaises(ValueError):
                prepare(reg, {'entries': []}, api, names, explicit=True)
            self.assertEqual(api.writes, 0)

    def test_selected_cli_requires_same_selection_plan_and_exclusive_receipt(self):
        api, reg = FakeGitHub(), self.selected_registry()
        with tempfile.TemporaryDirectory() as tmp:
            selection_file, plan_file, receipt_file = [Path(tmp) / name for name in ('selection.json', 'plan.json', 'receipt.jsonl')]
            selection_file.write_text(json.dumps(['type: bug']), encoding='utf-8')
            def read_fixture(path):
                return reg if path.name == 'registry.json' else {'entries': []}
            args = ['provision_minimum.py', '--group', 'selected', '--selection-file', str(selection_file)]
            with patch('provision_minimum.sys.argv', args), patch('provision_minimum.gh', api), \
                 patch('provision_minimum.read_json', side_effect=read_fixture), \
                 patch('provision_minimum.validate', return_value=[]), patch('provision_minimum.sys.stdout', new_callable=io.StringIO) as out:
                self.assertEqual(main(), 0)
                plan = json.loads(out.getvalue())
            plan_file.write_text(json.dumps(plan), encoding='utf-8')
            args += ['--apply', '--plan-file', str(plan_file), '--approve-plan', plan['plan_sha256'],
                     '--receipt-file', str(receipt_file)]
            with patch('provision_minimum.sys.argv', args), patch('provision_minimum.gh', api), \
                 patch('provision_minimum.read_json', side_effect=read_fixture), \
                 patch('provision_minimum.validate', return_value=[]), patch('provision_minimum.sys.stdout', new_callable=io.StringIO):
                self.assertEqual(main(), 0)
                self.assertEqual(main(), 1)
            self.assertEqual(api.writes, 1)
            self.assertEqual([json.loads(line)['event'] for line in receipt_file.read_text(encoding='utf-8').splitlines()],
                             ['start', 'write-started', 'label', 'complete'])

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
