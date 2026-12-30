import unittest
import contextlib
import io
import json
import subprocess
import tempfile
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from issue_migration import (
    GitHub, MAX_ITEMS, MINIMUM, REPOSITORY, REPOSITORY_ID, TRUSTED_REVISION_PAUSE,
    build_plan, execute, main, resume_cursor, verify_plan,
)
from preflight_item import prestate
from provision_minimum import fingerprint
from validate import LABEL_DIR, read_json

REGISTRY = read_json(LABEL_DIR / 'registry.json')
DISPOSITIONS = read_json(LABEL_DIR / 'legacy-dispositions.json')


def item(number):
    return {'number': number, 'node_id': f'I_{number}', 'state': 'open',
            'updated_at': '2026-12-24T12:00:00Z', 'labels': [{'name': 'manual'}]}


def source(items):
    report = {'mode': 'proposal-only', 'executable': False,
              'capture': {'repository': REPOSITORY, 'repositoryId': REPOSITORY_ID, 'issuesAndPullRequests': len(items)},
              'inputDigests': {'registrySha256': fingerprint(REGISTRY), 'dispositionsSha256': fingerprint(DISPOSITIONS)},
              'itemProposal': {'itemsProcessed': len(items),
                               'items': [{'number': row['number'], 'kind': 'issue', 'state': row['state'],
                                          'preState': prestate(row), 'investigationReasons': ['manual-review'],
                                          'cardinalityConflicts': []} for row in items]}}
    report['proposalSha256'] = fingerprint(report)
    return report


def selection(*numbers):
    return [{'number': number, 'add': ['review: required', 'status: needs-triage']} for number in numbers]


def receipt(events):
    return [{'executionId': '00000000-0000-4000-8000-000000000001', **event} for event in events]


class FakeGitHub:
    def __init__(self, items):
        self.items = {row['number']: deepcopy(row) for row in items}
        self.writes = []
        self.fail_write = False
        self.metadata_drift = False
        self.label_reads = 0
        self.issue_reads = {}
        self.drift_on_third_read = False
        self.remaining = 500
        self.main_revision = 'a' * 40

    def repository(self):
        return None

    def revision(self):
        return self.main_revision

    def rate_remaining(self):
        return self.remaining

    def labels(self):
        self.label_reads += 1
        result = []
        for entry in REGISTRY['labels']:
            if entry['name'] in MINIMUM:
                color = REGISTRY['namespacePolicies'][entry['namespace']]['color']
                result.append({'name': entry['name'], 'color': color, 'description': entry['description']})
        if self.metadata_drift and self.label_reads > 1:
            result[0]['color'] = '000000'
        return result

    def issue(self, number):
        self.issue_reads[number] = self.issue_reads.get(number, 0) + 1
        if self.drift_on_third_read and self.issue_reads[number] == 3:
            self.items[number]['labels'].append({'name': 'concurrent-human'})
        return deepcopy(self.items[number])

    def add(self, number, labels):
        self.writes.append(number)
        self.items[number]['labels'].extend({'name': label} for label in labels)
        self.items[number]['updated_at'] = '2026-12-24T12:01:00Z'
        if self.fail_write:
            raise RuntimeError('unknown outcome')


class IssueMigrationTests(unittest.TestCase):
    def test_live_adapter_checks_local_checkout_against_main(self):
        current = 'a' * 40
        for local, dirty, allowed in ((current, '', True), ('b' * 40, '', False),
                                      (current, ' M scripts/label-registry/issue_migration.py', False)):
            with self.subTest(local=local, dirty=dirty):
                responses = [subprocess.CompletedProcess([], 0, stdout=value) for value in
                             (local, dirty, json.dumps({'object': {'sha': current}}))]
                with patch('review_webhook_worker.subprocess.run', side_effect=responses):
                    if allowed:
                        self.assertEqual(GitHub().revision(), current)
                    else:
                        with self.assertRaisesRegex(ValueError, 'dirty or main revision changed'):
                            GitHub().revision()

    def setUp(self):
        self.items = [item(1), item(2)]
        self.report = source(self.items)
        self.plan = build_plan(self.report, selection(1, 2), REGISTRY, DISPOSITIONS)
        self.api, self.events = FakeGitHub(self.items), []

    def apply(self, *, plan=None, approved=None, after=0, maximum=10):
        selected = plan or self.plan
        return execute(selected, REGISTRY, DISPOSITIONS, self.api, approved or selected['planSha256'],
                       after, maximum, self.events.append)

    def test_plan_is_fingerprinted_and_does_not_write(self):
        self.assertEqual(self.plan['items'][0]['number'], 1)
        self.assertEqual(self.api.writes, [])
        verify_plan(self.plan, REGISTRY, DISPOSITIONS, self.plan['planSha256'])
        self.assertEqual(self.plan, build_plan(self.report, selection(2, 1), REGISTRY, DISPOSITIONS))

    def test_additive_apply_is_bounded_and_resumable(self):
        first = self.apply(maximum=1)
        self.assertEqual(first['status'], 'partial')
        self.assertEqual(first['resumeAfter'], 1)
        after = resume_cursor(receipt(self.events), self.plan, self.plan['planSha256'])
        second = self.apply(after=after, maximum=1)
        self.assertEqual(second['status'], 'complete')
        self.assertEqual(self.api.writes, [1, 2])
        self.assertIn('manual', [label['name'] for label in self.api.items[1]['labels']])
        self.assertEqual([event['event'] for event in self.events].count('write-started'), 2)

    def test_stale_item_is_skipped_and_reported_without_overwriting(self):
        self.api.items[1]['labels'].append({'name': 'human-added'})
        result = self.apply()
        self.assertEqual(result['status'], 'complete-with-skips')
        self.assertEqual(result['skipped'], 1)
        self.assertEqual(self.api.writes, [2])
        self.assertIn('human-added', [label['name'] for label in self.api.items[1]['labels']])

    def test_drift_after_metadata_check_stops_item_write(self):
        self.api.drift_on_third_read = True
        result = self.apply(maximum=1)
        self.assertEqual(result['skipped'], 1)
        self.assertEqual(self.api.writes, [])
        self.assertIn('concurrent-human', [label['name'] for label in self.api.items[1]['labels']])

    def test_uncertain_write_stops_before_next_item(self):
        self.api.fail_write = True
        result = self.apply()
        self.assertEqual(result, {'status': 'interrupted', 'resumeAfter': 0})
        self.assertEqual(self.api.writes, [1])
        self.assertEqual(self.events[-1]['event'], 'write-outcome-uncertain')
        with self.assertRaises(ValueError):
            resume_cursor(receipt(self.events), self.plan, self.plan['planSha256'])

    def test_post_write_race_is_reported_without_removing_human_label(self):
        original = self.api.add
        def concurrent(number, additions):
            original(number, additions)
            self.api.items[number]['labels'].append({'name': 'review: approved'})
        self.api.add = concurrent
        result = self.apply()
        self.assertEqual(result['status'], 'interrupted')
        self.assertEqual(self.events[-1]['event'], 'postcondition-drift')
        self.assertIn('review: approved', [label['name'] for label in self.api.items[1]['labels']])
        self.assertEqual(self.api.writes, [1])

    def test_resume_rejects_missing_or_altered_receipts(self):
        self.apply(maximum=1)
        altered = receipt(deepcopy(self.events))
        altered.pop(1)
        with self.assertRaises(ValueError):
            resume_cursor(altered, self.plan, self.plan['planSha256'])
        altered = receipt(deepcopy(self.events))
        altered[-1]['resumeAfter'] = 2
        with self.assertRaises(ValueError):
            resume_cursor(altered, self.plan, self.plan['planSha256'])

    def test_metadata_drift_and_receipt_failure_prevent_write(self):
        self.api.metadata_drift = True
        result = self.apply()
        self.assertEqual(result['status'], 'interrupted')
        self.assertEqual(self.api.writes, [])
        self.assertEqual(self.events[-1]['event'], 'label-metadata-drift')
        self.api = FakeGitHub(self.items)
        def fail_receipt(entry):
            raise OSError('no receipt storage')
        with self.assertRaises(OSError):
            execute(self.plan, REGISTRY, DISPOSITIONS, self.api, self.plan['planSha256'], 0, 1, fail_receipt)
        self.assertEqual(self.api.writes, [])

    def test_approval_or_plan_tampering_fails_before_write(self):
        with self.assertRaises(ValueError):
            self.apply(approved='wrong')
        bad = deepcopy(self.plan)
        bad['items'][0]['add'].append('control: do-not-merge')
        with self.assertRaises(ValueError):
            self.apply(plan=bad)
        self.assertEqual(self.api.writes, [])

    def test_conflicting_manual_state_and_closed_items_cannot_be_planned(self):
        row = item(3)
        row['labels'].append({'name': 'review: approved'})
        with self.assertRaises(ValueError):
            build_plan(source([row]), selection(3), REGISTRY, DISPOSITIONS)
        row['labels'].pop()
        row['state'] = 'closed'
        with self.assertRaises(ValueError):
            build_plan(source([row]), selection(3), REGISTRY, DISPOSITIONS)

    def test_existing_review_category_blocks_triage_but_not_other_additions(self):
        row = item(3)
        row['labels'].append({'name': 'Review-Type: security'})
        report = source([row])
        with self.assertRaisesRegex(ValueError, 'existing review category'):
            build_plan(report, [{'number': 3, 'add': ['review-type: triage']}], REGISTRY, DISPOSITIONS)
        plan = build_plan(report, [{'number': 3, 'add': ['status: needs-triage']}], REGISTRY, DISPOSITIONS)
        verify_plan(plan, REGISTRY, DISPOSITIONS, plan['planSha256'])

    def test_previously_approved_plan_with_review_category_conflict_is_rejected(self):
        plan = deepcopy(self.plan)
        plan['items'][0]['preState']['labels'].append('review-type: security')
        plan['items'][0]['preState']['labels'].sort()
        plan['items'][0]['add'] = ['review-type: triage']
        del plan['planSha256']
        plan['planSha256'] = fingerprint(plan)
        with self.assertRaisesRegex(ValueError, 'existing review category'):
            self.apply(plan=plan)
        self.assertEqual(self.api.writes, [])

    def test_manual_namespace_variants_reject_planning_and_refingerprinted_execution(self):
        examples = [
            (' Review : approved ', 'review: required'),
            ('REVIEW\t: approved', 'review: required'),
            (' Review - Type : security ', 'review-type: triage'),
            ('REVIEW-TYPE\t: security', 'review-type: triage'),
            (' Status : in-progress ', 'status: needs-triage'),
        ]
        for existing, addition in examples:
            with self.subTest(existing=existing):
                row = item(3)
                row['labels'].append({'name': existing})
                with self.assertRaises(ValueError):
                    build_plan(source([row]), [{'number': 3, 'add': [addition]}], REGISTRY, DISPOSITIONS)
                forged = deepcopy(self.plan)
                forged['items'] = forged['items'][:1]
                forged['items'][0]['number'] = 3
                forged['items'][0]['preState'] = prestate(row)
                forged['items'][0]['add'] = [addition]
                del forged['planSha256']
                forged['planSha256'] = fingerprint(forged)
                self.api = FakeGitHub([row])
                with self.assertRaises(ValueError):
                    self.apply(plan=forged)
                self.assertEqual(self.api.writes, [])

    def test_invalid_cursor_budget_or_partial_source_fails_closed(self):
        for after, maximum in [(3, 1), (0, MAX_ITEMS + 1)]:
            with self.assertRaises(ValueError):
                self.apply(after=after, maximum=maximum)
        self.report['itemProposal']['items'][0]['number'] = 9
        with self.assertRaises(ValueError):
            build_plan(self.report, selection(1), REGISTRY, DISPOSITIONS)
        self.assertEqual(self.api.writes, [])

    def test_repository_or_disposition_drift_is_rejected(self):
        def wrong_repository():
            raise ValueError('unexpected repository')
        self.api.repository = wrong_repository
        with self.assertRaises(ValueError):
            self.apply()
        changed = deepcopy(DISPOSITIONS)
        changed['entries'][0]['condition'] = 'manual-investigation-required'
        with self.assertRaises(ValueError):
            verify_plan(self.plan, REGISTRY, changed, self.plan['planSha256'])
        self.assertEqual(self.api.writes, [])

    def test_low_rate_budget_stops_before_writes(self):
        self.api.remaining = 5
        with self.assertRaises(ValueError):
            self.apply()
        self.assertEqual(self.api.writes, [])

    def test_mid_batch_rate_pause_emits_resumable_checkpoint(self):
        budgets = iter([500, 500, 5])
        self.api.rate_remaining = lambda: next(budgets)
        result = self.apply(maximum=2)
        self.assertEqual(result['status'], 'partial')
        self.assertEqual(result['stopReason'], 'rate-budget-low')
        self.assertEqual(self.api.writes, [1])
        self.assertEqual(resume_cursor(receipt(self.events), self.plan, self.plan['planSha256']), 1)

    def test_operator_stop_after_revalidation_prevents_write_and_can_resume(self):
        stops = iter([False, True])
        result = execute(self.plan, REGISTRY, DISPOSITIONS, self.api, self.plan['planSha256'],
                         0, 2, self.events.append, lambda: next(stops))
        self.assertEqual(result['stopReason'], 'operator-stop')
        self.assertEqual(self.api.writes, [])
        self.assertEqual(resume_cursor(receipt(self.events), self.plan, self.plan['planSha256']), 0)
        self.events.clear()
        result = self.apply(maximum=2)
        self.assertEqual(result['status'], 'complete')
        self.assertEqual(self.api.writes, [1, 2])

    def test_operator_stop_after_one_write_keeps_completed_cursor(self):
        stops = iter([False, False, False, True])
        result = execute(self.plan, REGISTRY, DISPOSITIONS, self.api, self.plan['planSha256'],
                         0, 2, self.events.append, lambda: next(stops))
        self.assertEqual(result['stopReason'], 'operator-stop')
        self.assertEqual(self.api.writes, [1])
        self.assertEqual(resume_cursor(receipt(self.events), self.plan, self.plan['planSha256']), 1)

    def test_intent_callback_drift_stops_before_write(self):
        for drift in ('issue', 'metadata', 'revision', 'repository', 'stop'):
            with self.subTest(drift=drift):
                self.api, self.events = FakeGitHub(self.items), []
                stop = {'requested': False}
                def emit(entry):
                    self.events.append(deepcopy(entry))
                    if entry['event'] == 'write-started':
                        if drift == 'issue':
                            self.api.items[1]['labels'].append({'name': 'status: in-progress'})
                        elif drift == 'metadata':
                            self.api.metadata_drift = True
                        elif drift == 'revision':
                            self.api.main_revision = 'b' * 40
                        elif drift == 'repository':
                            def changed_repository():
                                raise ValueError('repository identity changed')
                            self.api.repository = changed_repository
                        else:
                            stop['requested'] = True
                result = execute(self.plan, REGISTRY, DISPOSITIONS, self.api, self.plan['planSha256'],
                                 0, 2, emit, lambda: stop['requested'])
                self.assertEqual(self.api.writes, [])
                if drift == 'revision':
                    self.assertEqual(result['status'], 'partial')
                    self.assertEqual(result['stopReason'], TRUSTED_REVISION_PAUSE)
                    self.assertEqual(self.events[-2]['event'], 'write-not-attempted')
                    self.assertEqual(resume_cursor(receipt(self.events), self.plan, self.plan['planSha256']), 0)
                else:
                    self.assertEqual(result['status'], 'interrupted')
                    self.assertEqual(self.events[-1]['event'], 'write-not-attempted')
                    with self.assertRaises(ValueError):
                        resume_cursor(receipt(self.events), self.plan, self.plan['planSha256'])

    def test_revision_pause_preserves_verified_and_skipped_prefix_and_resumes_unattempted_item(self):
        items = self.items + [item(3)]
        self.plan = build_plan(source(items), selection(1, 2, 3), REGISTRY, DISPOSITIONS)
        self.api = FakeGitHub(items)
        self.api.items[1]['labels'].append({'name': 'human-change'})
        revision = self.api.revision

        def moving_main():
            if self.api.writes:
                raise ValueError('dirty or main revision changed')
            return revision()

        self.api.revision = moving_main
        result = self.apply()
        self.assertEqual((result['status'], result['stopReason']), ('partial', TRUSTED_REVISION_PAUSE))
        self.assertEqual((result['skipped'], result['applied'], result['resumeAfter']), (1, 1, 2))
        self.assertEqual(self.api.writes, [2])
        records = [{'recordedAtUtc': '2026-12-24T12:03:00+00:00', 'runId': None, **row}
                   for row in receipt(self.events)]
        cursor = resume_cursor(records, self.plan, self.plan['planSha256'])
        self.assertEqual(cursor, 2)
        self.api.main_revision = 'b' * 40
        self.api.revision = revision
        self.events = []
        self.assertEqual(self.apply(after=cursor)['status'], 'complete')
        self.assertEqual(self.api.writes, [2, 3])
        self.assertEqual(records[-2]['event'], 'write-not-attempted')

    def test_revision_pause_rejects_unproven_or_tampered_tails(self):
        revisions = iter(['a' * 40, 'b' * 40])
        self.api.revision = lambda: next(revisions)
        self.assertEqual(self.apply()['stopReason'], TRUSTED_REVISION_PAUSE)
        records = receipt(self.events)
        for index, field, value in (
                (1, 'number', 2), (1, 'number', True), (1, 'nodeId', 'other'),
                (1, 'beforeLabels', []), (1, 'intendedAdditions', ['status: needs-triage']),
                (2, 'number', 2), (2, 'event', 'write-outcome-uncertain'), (2, 'attempted', True),
                (3, 'resumeAfter', 1), (3, 'stopReason', 'operator-stop'), (3, 'planSha256', '0' * 64)):
            with self.subTest(index=index, field=field, value=value):
                altered = deepcopy(records)
                altered[index][field] = value
                with self.assertRaises(ValueError):
                    resume_cursor(altered, self.plan, self.plan['planSha256'])
        uncertain = {**records[2], 'event': 'postcondition-drift'}
        for altered in (records[:-1], records[:2] + records[-1:],
                        records[:2] + [uncertain] + records[2:]):
            with self.assertRaises(ValueError):
                resume_cursor(altered, self.plan, self.plan['planSha256'])
        self.assertEqual(self.api.writes, [])

    def test_intent_callback_cannot_change_approved_plan(self):
        def emit(entry):
            self.events.append(deepcopy(entry))
            if entry['event'] == 'write-started':
                entry['intendedAdditions'].append('unapproved')
                entry['beforeLabels'].append('unapproved')
                self.plan['items'][0]['add'].append('unapproved')
        result = execute(self.plan, REGISTRY, DISPOSITIONS, self.api, self.plan['planSha256'], 0, 1, emit)
        self.assertEqual(result['status'], 'partial')
        self.assertNotIn('unapproved', [x['name'] for x in self.api.items[1]['labels']])
        self.assertEqual(self.api.writes, [1])

    def test_stop_switch_read_error_interrupts_without_write(self):
        def fail():
            raise OSError('switch unavailable')
        result = execute(self.plan, REGISTRY, DISPOSITIONS, self.api, self.plan['planSha256'],
                         0, 2, self.events.append, fail)
        self.assertEqual(result['status'], 'interrupted')
        self.assertEqual(self.api.writes, [])
        with self.assertRaises(ValueError):
            resume_cursor(receipt(self.events), self.plan, self.plan['planSha256'])

    def test_protected_namespace_cannot_be_selected(self):
        changed = deepcopy(REGISTRY)
        changed['namespacePolicies']['review']['protected'] = True
        with self.assertRaises(ValueError):
            build_plan(self.report, selection(1), changed, DISPOSITIONS)
        self.assertEqual(self.api.writes, [])

    def test_cli_persists_and_validates_partial_receipt_before_resume(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            plan_file, first, second = root / 'plan.json', root / 'first.jsonl', root / 'second.jsonl'
            plan_file.write_text(json.dumps(self.plan), encoding='utf-8')
            def load(path):
                if path.name == 'registry.json':
                    return REGISTRY
                if path.name == 'legacy-dispositions.json':
                    return DISPOSITIONS
                if path == plan_file:
                    return json.loads(path.read_text(encoding='utf-8'))
                return {}
            base = ['issue_migration.py', '--apply', '--plan-file', str(plan_file),
                    '--approve-plan', self.plan['planSha256'], '--max-items', '1']
            with patch('issue_migration.read_json', side_effect=load), patch('issue_migration.validate', return_value=[]), \
                 patch('issue_migration.GitHub', return_value=self.api), contextlib.redirect_stdout(io.StringIO()):
                with patch('issue_migration.sys.argv', base + ['--receipt-file', str(first)]):
                    self.assertEqual(main(), 1)
                records = [json.loads(line) for line in first.read_text(encoding='utf-8').splitlines()]
                self.assertEqual(records[0]['event'], 'batch-start')
                self.assertEqual(records[-1]['status'], 'partial')
                with patch('issue_migration.sys.argv', base + ['--resume-from', str(first), '--receipt-file', str(second)]):
                    self.assertEqual(main(), 0)
                self.assertEqual(self.api.writes, [1, 2])

    def test_cli_stop_file_pauses_without_writing_and_can_resume(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            plan_file, first, second, stop = (root / 'plan.json', root / 'first.jsonl',
                                               root / 'second.jsonl', root / 'stop')
            plan_file.write_text(json.dumps(self.plan), encoding='utf-8')
            stop.touch()
            def load(path):
                if path.name == 'registry.json':
                    return REGISTRY
                if path.name == 'legacy-dispositions.json':
                    return DISPOSITIONS
                if path == plan_file:
                    return json.loads(path.read_text(encoding='utf-8'))
                return {}
            base = ['issue_migration.py', '--apply', '--plan-file', str(plan_file),
                    '--approve-plan', self.plan['planSha256'], '--max-items', '2', '--stop-file', str(stop)]
            with patch('issue_migration.read_json', side_effect=load), patch('issue_migration.validate', return_value=[]), \
                 patch('issue_migration.GitHub', return_value=self.api), contextlib.redirect_stdout(io.StringIO()):
                with patch('issue_migration.sys.argv', base + ['--receipt-file', str(first)]):
                    self.assertEqual(main(), 1)
                self.assertEqual(self.api.writes, [])
                records = [json.loads(line) for line in first.read_text(encoding='utf-8').splitlines()]
                self.assertEqual(records[-1]['stopReason'], 'operator-stop')
                stop.unlink()
                with patch('issue_migration.sys.argv', base + ['--resume-from', str(first), '--receipt-file', str(second)]):
                    self.assertEqual(main(), 0)
                self.assertEqual(self.api.writes, [1, 2])


if __name__ == '__main__':
    unittest.main()
