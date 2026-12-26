import contextlib
import io
import json
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

import pr_component_migration as component
from issue_migration import execute, resume_cursor
from pr_migration import main
from provision_minimum import fingerprint
from test_issue_migration import DISPOSITIONS, REGISTRY, receipt

RULES = json.loads((component.CLASSIFIER_DIR / 'rules.json').read_text())
EXPORT = 'component: export'
REALTIME = 'component: realtime'


def native(number, path):
    return {'number': number, 'id': f'PR_{number}', 'state': 'open', 'draft': False,
            'updatedAt': '2026-12-24T12:00:00Z', 'head': 'a' * 40, 'base': 'b' * 40,
            'authorId': 123, 'authorLogin': 'member', 'authorType': 'User',
            'fileCount': 1, 'paths': [path], 'labels': ['manual']}


class FakeGitHub:
    def __init__(self):
        self.items = {41: native(41, 'src/Coglatas.Application/TenantExports/TenantExportService.cs'),
                      42: native(42, 'src/Coglatas.Web/Realtime/AppHub.cs')}
        self.items[42]['draft'] = True
        self.writes = []
        self.revision_id = 'c' * 40

    def repository(self):
        pass

    def revision(self):
        return self.revision_id

    def rate_remaining(self):
        return 500

    def labels(self):
        return [{'name': entry['name'], 'description': entry['description'], 'color': '5319E7'}
                for entry in REGISTRY['labels'] if entry['name'] in component.ALLOWED]

    def issue(self, number):
        return component.as_pr(deepcopy(self.items[number]))

    def add(self, number, labels):
        self.writes.append((number, labels))
        self.items[number]['labels'].extend(labels)
        self.items[number]['labels'].sort()
        self.items[number]['updatedAt'] = '2026-12-24T12:01:00Z'


class ComponentMigrationTests(unittest.TestCase):
    def setUp(self):
        self.api, self.events = FakeGitHub(), []
        self.selections = [{'number': 42, 'label': REALTIME}, {'number': 41, 'label': EXPORT}]
        self.plan = component.build_plan(self.selections, REGISTRY, DISPOSITIONS, RULES, self.api)

    def apply(self, *, max_items=10, after=0, approved=None, emit=None):
        return execute(self.plan, REGISTRY, DISPOSITIONS, self.api, approved or self.plan['planSha256'],
                       after, max_items, emit or self.events.append,
                       verifier=lambda *args: component.verify_plan(*args, rules=RULES),
                       allowed_labels=component.ALLOWED, kind='pull-request',
                       item_matches=component.matches, post_matches=component.post_matches)

    def test_exact_plan_binds_both_components_and_resumes_bounded_writes(self):
        self.assertEqual(self.api.writes, [])
        self.assertEqual([item['add'] for item in self.plan['items']], [[EXPORT], [REALTIME]])
        self.assertEqual(self.plan['items'][0]['native']['base'], 'b' * 40)
        self.assertTrue(self.plan['items'][1]['native']['draft'])
        self.assertEqual(self.apply(max_items=1)['status'], 'partial')
        cursor = resume_cursor(receipt(self.events), self.plan, self.plan['planSha256'])
        self.assertEqual(self.apply(after=cursor)['status'], 'complete')
        self.assertEqual(self.api.writes, [(41, [EXPORT]), (42, [REALTIME])])
        self.assertEqual(self.api.items[41]['labels'], [EXPORT, 'manual'])

    def test_plan_rejects_held_targets_wrong_scope_and_manual_components(self):
        for number in component.HELD:
            with self.subTest(number=number), self.assertRaisesRegex(ValueError, 'quarantined, or reserved'):
                component.build_plan([{'number': number, 'label': EXPORT}], REGISTRY, DISPOSITIONS, RULES, self.api)
        for label in ('component: audit-log', 'review: required'):
            with self.subTest(label=label), self.assertRaisesRegex(ValueError, 'allowlist'):
                component.build_plan([{'number': 41, 'label': label}], REGISTRY, DISPOSITIONS, RULES, self.api)
        for key, value in (('draft', 'unknown'), ('paths', ['docs/guide.md']), ('labels', [' Component : manual '])):
            with self.subTest(key=key):
                api = FakeGitHub()
                api.items[41][key] = value
                with self.assertRaises(ValueError):
                    component.build_plan(self.selections, REGISTRY, DISPOSITIONS, RULES, api)
                self.assertEqual(api.writes, [])

    def test_hash_registry_and_rule_changes_fail_closed(self):
        with self.assertRaisesRegex(ValueError, 'exact approval'):
            self.apply(approved='0' * 64)
        rules = deepcopy(RULES)
        rules['rules'].pop()
        with self.assertRaisesRegex(ValueError, 'exact approval'):
            component.verify_plan(self.plan, REGISTRY, DISPOSITIONS, self.plan['planSha256'], rules=rules)
        registry = deepcopy(REGISTRY)
        next(entry for entry in registry['labels'] if entry['name'] == EXPORT).pop('automationOwner')
        with self.assertRaisesRegex(ValueError, 'owner'):
            component.build_plan(self.selections, registry, DISPOSITIONS, RULES, self.api)
        self.plan['items'][0]['evidencePaths'] = ['docs/guide.md']
        self.plan['planSha256'] = fingerprint({key: value for key, value in self.plan.items() if key != 'planSha256'})
        with self.assertRaisesRegex(ValueError, 'evidence'):
            self.apply()
        self.assertEqual(self.api.writes, [])

    def test_scope_drift_after_intent_prevents_post(self):
        for key, value in (('head', 'd' * 40), ('base', 'e' * 40), ('paths', ['docs/guide.md']),
                           ('labels', ['manual', 'late']), ('draft', True)):
            with self.subTest(key=key):
                self.api, self.events = FakeGitHub(), []
                def emit(entry):
                    self.events.append(entry)
                    if entry['event'] == 'write-started':
                        self.api.items[41][key] = value
                self.assertEqual(self.apply(emit=emit)['status'], 'interrupted')
                self.assertEqual(self.events[-1]['event'], 'write-not-attempted')
                self.assertEqual(self.api.writes, [])

    def test_postcondition_detects_base_drift_with_observed_addition(self):
        add = self.api.add

        def concurrent(number, labels):
            add(number, labels)
            self.api.items[number]['base'] = 'e' * 40

        self.api.add = concurrent
        self.assertEqual(self.apply()['status'], 'interrupted')
        self.assertEqual(self.api.writes, [(41, [EXPORT])])
        self.assertEqual(self.events[-1]['event'], 'postcondition-drift')
        with self.assertRaises(ValueError):
            resume_cursor(receipt(self.events), self.plan, self.plan['planSha256'])

    def test_component_cli_rechecks_external_writer_gate_after_intent(self):
        with tempfile.TemporaryDirectory() as directory:
            plan_file = Path(directory) / 'plan.json'
            plan_file.write_text(json.dumps(self.plan))
            receipt_file = Path(directory) / 'receipt.jsonl'
            argv = ['pr_migration.py', '--apply', '--plan-file', str(plan_file), '--receipt-file',
                    str(receipt_file), '--approve-plan', self.plan['planSha256']]

            def observe(_api, number):
                return deepcopy(self.api.items[number])

            with patch('pr_migration.sys.argv', argv), \
                 patch('pr_component_migration.snapshot', side_effect=observe), \
                 patch('issue_migration.GitHub.repository'), \
                 patch('issue_migration.GitHub.rate_remaining', return_value=500), \
                 patch('issue_migration.GitHub.labels', side_effect=self.api.labels), \
                 patch('issue_migration.GitHub.revision', return_value=self.api.revision_id), \
                 patch('issue_migration.GitHub.add') as add, \
                 patch('review_webhook_worker.external_writer_gate',
                       side_effect=[None, ValueError('competing writer state unavailable')]) as gate, \
                 contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(), 1)
            add.assert_not_called()
            self.assertEqual(gate.call_count, 2)
            self.assertTrue(all(call.kwargs == {'include_initial_pr': True} for call in gate.call_args_list))
            records = [json.loads(line) for line in receipt_file.read_text().splitlines()]
            self.assertEqual([row['event'] for row in records[:3]], ['batch-start', 'write-started', 'write-not-attempted'])


if __name__ == '__main__':
    unittest.main()
