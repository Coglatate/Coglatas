import unittest
import subprocess
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote
from unittest.mock import patch
from pathlib import Path

from apply_initial_issue import gh, run as actual_run

def run(*args, **kwargs):
    kwargs.setdefault('expected_revision', 'a' * 40)
    return actual_run(*args, **kwargs)

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
EVENT = {'action': 'opened', 'repository': {'full_name': 'Coglatate/Coglatas', 'id': 1261244608},
         'issue': {'number': 42, 'node_id': 'I_42', 'created_at': '2026-12-24T11:59:00Z',
                   'updated_at': '2026-12-24T11:59:00Z'}}
NAMES = ['review: required', 'review-type: triage', 'status: needs-triage']
REGISTRY = {'status': 'active', 'namespacePolicies': {'test': {'autoAssignable': False, 'protected': False, 'color': 'ABCDEF'}},
            'labels': [{'name': name, 'namespace': 'test', 'lifecycle': 'active', 'description': name, 'automationOwner': 'initial-issue-triage'} for name in NAMES]}


class FakeApi:
    def __init__(self):
        self.item = {'number': 42, 'node_id': 'I_42', 'state': 'open', 'updated_at': '2026-12-24T11:59:00Z',
                     'created_at': '2026-12-24T11:59:00Z'}
        self.labels = [{'name': 'ci'}]
        self.writes = 0
        self.drift = False
        self.reads = 0
        self.fail_write = False
        self.repository_reads = 0
        self.wrong_repository_on_second_read = False
        self.revision_drift = False
        self.metadata_drift = False

    def __call__(self, args):
        if args[0].endswith('/git/ref/heads/main'):
            return {'object': {'sha': ('b' if self.revision_drift else 'a') * 40}}
        if '--method' in args:
            self.writes += 1
            if self.fail_write:
                raise RuntimeError('failure')
            self.labels.extend({'name': part.split('=', 1)[1]} for part in args if part.startswith('labels[]='))
            return deepcopy(self.labels)
        if args[0] == 'repos/Coglatate/Coglatas':
            self.repository_reads += 1
            identity = 1 if self.wrong_repository_on_second_read and self.repository_reads == 2 else 1261244608
            return {'id': identity, 'full_name': 'Coglatate/Coglatas'}
        if '/labels/' in args[0]:
            name = unquote(args[0].split('/labels/', 1)[1])
            return {'name': name, 'color': '000000' if self.metadata_drift else 'abcdef', 'description': name}
        if '/labels?' in args[0]:
            return deepcopy(self.labels)
        self.reads += 1
        item = deepcopy(self.item)
        if self.drift and self.reads > 1:
            item['state'] = 'closed'
        return item


class InitialIssueTests(unittest.TestCase):
    def test_audit_cannot_mutate_bound_additions_or_caller_evidence(self):
        api = FakeApi()
        event = deepcopy(EVENT)
        registry = deepcopy(REGISTRY)
        plan = run(deepcopy(api), registry, event, False, now=NOW)
        def audit(entry):
            entry['add'].append('unapproved')
            entry['before'].append('invented')
            event['issue']['number'] = 99
            registry['labels'][0]['description'] = 'changed'
        result = run(api, registry, event, True, now=NOW, audit=audit,
                     expected_plan=plan['plan_sha256'])
        self.assertEqual(result['status'], 'applied-and-verified')
        self.assertEqual(result['add'], sorted(NAMES))
        self.assertNotIn('unapproved', result['after'])
        self.assertEqual(api.writes, 1)

    def test_audit_time_label_or_state_drift_stops_before_post(self):
        for drift in ('manual-label', 'closed', 'timestamp'):
            api = FakeApi()
            plan = run(deepcopy(api), REGISTRY, EVENT, False, now=NOW)
            def audit(_):
                if drift == 'manual-label':
                    api.labels.append({'name': 'review: approved'})
                elif drift == 'closed':
                    api.item['state'] = 'closed'
                else:
                    api.item['updated_at'] = '2026-12-24T12:00:00Z'
            with self.subTest(drift=drift):
                result = run(api, REGISTRY, EVENT, True, now=NOW, audit=audit,
                             expected_plan=plan['plan_sha256'])
                self.assertEqual(result['status'], 'skipped-drift')
                self.assertEqual(api.writes, 0)

    def test_event_expiring_during_audit_stops_before_post(self):
        api = FakeApi()
        current = [NOW]
        clock = lambda: current[0]
        plan = run(deepcopy(api), REGISTRY, EVENT, False, now=clock)
        def audit(_):
            current[0] += timedelta(minutes=11)
        with self.assertRaisesRegex(ValueError, 'stale'):
            run(api, REGISTRY, EVENT, True, now=clock, audit=audit,
                expected_plan=plan['plan_sha256'])
        self.assertEqual(api.writes, 0)

    def test_reopened_uses_update_time_and_stops_if_it_expires_during_audit(self):
        event = deepcopy(EVENT)
        event['action'] = 'reopened'
        event['issue']['created_at'] = '2026-01-01T00:00:00Z'
        api = FakeApi()
        api.item['created_at'] = event['issue']['created_at']
        clock_now = [NOW]
        clock = lambda: clock_now[0]
        plan = run(deepcopy(api), REGISTRY, event, False, now=clock)
        applied = run(deepcopy(api), REGISTRY, event, True, now=clock, audit=lambda _: None,
                      expected_plan=plan['plan_sha256'])
        self.assertEqual(applied['status'], 'applied-and-verified')
        def audit(_):
            clock_now[0] += timedelta(minutes=11)
        with self.assertRaisesRegex(ValueError, 'stale'):
            run(api, REGISTRY, event, True, now=clock, audit=audit,
                expected_plan=plan['plan_sha256'])
        self.assertEqual(api.writes, 0)

    def test_edited_uses_update_time_and_stops_if_it_expires_during_audit(self):
        event = deepcopy(EVENT)
        event['action'] = 'edited'
        event['issue']['created_at'] = '2026-01-01T00:00:00Z'
        api = FakeApi()
        api.item['created_at'] = event['issue']['created_at']
        clock_now = [NOW]
        clock = lambda: clock_now[0]
        plan = run(deepcopy(api), REGISTRY, event, False, now=clock)
        applied = run(deepcopy(api), REGISTRY, event, True, now=clock, audit=lambda _: None,
                      expected_plan=plan['plan_sha256'])
        self.assertEqual(applied['status'], 'applied-and-verified')
        def audit(_):
            clock_now[0] += timedelta(minutes=11)
        with self.assertRaisesRegex(ValueError, 'stale'):
            run(api, REGISTRY, event, True, now=clock, audit=audit,
                expected_plan=plan['plan_sha256'])
        self.assertEqual(api.writes, 0)

    def test_metadata_changed_during_audit_stops_before_post(self):
        api = FakeApi()
        plan = run(deepcopy(api), REGISTRY, EVENT, False, now=NOW)
        def audit(_):
            api.metadata_drift = True
        with self.assertRaisesRegex(ValueError, 'metadata changed'):
            run(api, REGISTRY, EVENT, True, now=NOW, audit=audit,
                expected_plan=plan['plan_sha256'])
        self.assertEqual(api.writes, 0)

    def test_revision_drift_after_intent_stops_write(self):
        api = FakeApi()
        api.revision_drift = True
        plan = run(api, REGISTRY, EVENT, False, now=NOW, expected_revision='a' * 40)
        self.assertEqual(plan['event_revision'], 'a' * 40)
        self.assertEqual(plan['created_at'], EVENT['issue']['created_at'])
        self.assertEqual(plan['updated_at'], EVENT['issue']['updated_at'])
        self.assertEqual(plan['repository_id'], 1261244608)
        with self.assertRaisesRegex(ValueError, 'trusted main revision changed'):
            run(api, REGISTRY, EVENT, True, now=NOW, audit=lambda _: None,
                expected_plan=plan['plan_sha256'], expected_revision='a' * 40)
        self.assertEqual(api.writes, 0)

    def test_missing_revision_cannot_write(self):
        api = FakeApi()
        plan = actual_run(api, REGISTRY, EVENT, False, now=NOW)
        with self.assertRaisesRegex(ValueError, 'trusted main revision is unavailable'):
            actual_run(api, REGISTRY, EVENT, True, now=NOW, audit=lambda _: None, expected_plan=plan['plan_sha256'])
        self.assertEqual(api.writes, 0)

    def test_whitespace_prefixed_manual_classification_is_preserved(self):
        api = FakeApi()
        for label in ('  Review : approved', 'review - type : manual'):
            api = FakeApi()
            api.labels.append({'name': label})
            self.assertEqual(self.execute(api)['status'], 'skipped-existing-classification')
            self.assertEqual(api.writes, 0)

    def test_workflow_admits_reopened_canary_by_exact_string_before_planning(self):
        workflow = (Path(__file__).resolve().parents[2] / '.github/workflows/initial-issue-triage.yml').read_text(encoding='utf-8')
        plan_job = workflow.split('\n  plan:\n', 1)[1].split('\n    runs-on:', 1)[0]
        condition = ' '.join(plan_job.split())
        self.assertIn(
            "(github.event.action == 'reopened' && vars.REOPENED_ISSUE_TRIAGE_ENABLED == 'true' && "
            "(vars.REOPENED_ISSUE_TRIAGE_CANARY_NUMBER == '' || "
            "vars.REOPENED_ISSUE_TRIAGE_CANARY_NUMBER == format('{0}', github.event.issue.number)))",
            condition,
        )

    def test_workflow_admits_edited_canary_by_exact_string_before_planning(self):
        workflow = (Path(__file__).resolve().parents[2] / '.github/workflows/initial-issue-triage.yml').read_text(encoding='utf-8')
        plan_job = workflow.split('\n  plan:\n', 1)[1].split('\n    runs-on:', 1)[0]
        self.assertIn(
            "(github.event.action == 'edited' && vars.EDITED_ISSUE_TRIAGE_ENABLED == 'true' && "
            "(vars.EDITED_ISSUE_TRIAGE_CANARY_NUMBER == '' || "
            "vars.EDITED_ISSUE_TRIAGE_CANARY_NUMBER == format('{0}', github.event.issue.number)))",
            ' '.join(plan_job.split()),
        )

    def test_workflow_reruns_cannot_apply_and_retained_artifact_is_verified(self):
        workflow = (Path(__file__).resolve().parents[2] / '.github/workflows/initial-issue-triage.yml').read_text(encoding='utf-8')
        apply_job = workflow.split('\n  apply:\n', 1)[1]
        self.assertIn("needs.plan.outputs.status == 'planned' && github.run_attempt == 1", apply_job)
        self.assertIn('actions/download-artifact@', apply_job)
        self.assertIn('sha256sum "$intent"', apply_job)
        self.assertIn('"$EXPECTED_ARTIFACT"', apply_job)

    def execute(self, api, event=EVENT, registry=REGISTRY, apply=True):
        planned = run(deepcopy(api), registry, event, False, now=NOW)
        return run(api, registry, event, apply, now=NOW, audit=lambda entry: None, expected_plan=planned.get('plan_sha256'))

    def test_additive_apply_and_repeat_preserves_selector(self):
        api = FakeApi()
        first = self.execute(api)
        self.assertEqual(first['status'], 'applied-and-verified')
        self.assertIn('ci', first['after'])
        self.assertEqual(self.execute(api)['status'], 'unchanged')
        self.assertEqual(api.writes, 1)

    def test_drift_and_existing_classification_skip(self):
        api = FakeApi()
        api.drift = True
        self.assertEqual(self.execute(api)['status'], 'skipped-drift')
        self.assertEqual(api.writes, 0)
        api = FakeApi()
        api.labels.append({'name': 'review: approved'})
        self.assertEqual(self.execute(api)['status'], 'skipped-existing-classification')
        self.assertEqual(api.writes, 0)

    def test_failure_and_policy_gate(self):
        api = FakeApi()
        api.fail_write = True
        self.assertEqual(self.execute(api)['status'], 'write-or-verification-unknown')
        registry = deepcopy(REGISTRY)
        registry['labels'][0]['automationOwner'] = 'other'
        with self.assertRaises(ValueError):
            self.execute(FakeApi(), registry=registry)

    def test_write_start_is_recorded_before_uncertain_write(self):
        api = FakeApi()
        api.fail_write = True
        events = []
        def audit(entry):
            self.assertEqual(api.writes, 0)
            events.append(entry)
        planned = run(deepcopy(api), REGISTRY, EVENT, False, now=NOW)
        result = run(api, REGISTRY, EVENT, True, now=NOW, audit=audit, expected_plan=planned['plan_sha256'])
        self.assertEqual(result['status'], 'write-or-verification-unknown')
        self.assertEqual(events, [{'event': 'write-started', 'number': 42, 'node_id': 'I_42',
                                   'event_action': 'opened', 'event_updated_at': EVENT['issue']['updated_at'],
                                   'before': ['ci'], 'add': sorted(NAMES),
                                   'plan_sha256': planned['plan_sha256']}])

    def test_reopened_unclassified_issue_gets_additive_triage_once(self):
        event = deepcopy(EVENT)
        event['action'] = 'reopened'
        event['issue']['created_at'] = '2020-01-01T00:00:00Z'
        api = FakeApi()
        api.item['created_at'] = event['issue']['created_at']
        first = self.execute(api, event)
        self.assertEqual(first['status'], 'applied-and-verified')
        self.assertEqual(first['event_action'], 'reopened')
        self.assertIn('ci', first['after'])
        self.assertEqual(self.execute(api, event)['status'], 'skipped-existing-classification')
        self.assertEqual(api.writes, 1)

    def test_reopened_existing_review_or_status_is_not_supplemented(self):
        event = deepcopy(EVENT)
        event['action'] = 'reopened'
        for name in ('review: required', 'review: approved', 'review-type: triage',
                     'status: needs-triage', 'Review: Pending', '  Review : approved', 'review - type : manual'):
            api = FakeApi()
            api.labels.append({'name': name})
            self.assertEqual(self.execute(api, event)['status'], 'skipped-existing-classification')
            self.assertEqual(api.writes, 0)

    def test_reopened_event_requires_recent_matching_updated_at_and_open_state(self):
        event = deepcopy(EVENT)
        event['action'] = 'reopened'
        for timestamp in ('2026-12-24T11:00:00Z', '2026-12-24T12:01:00Z'):
            event['issue']['updated_at'] = timestamp
            with self.assertRaises(ValueError):
                self.execute(FakeApi(), event)
        event['issue']['updated_at'] = EVENT['issue']['updated_at']
        api = FakeApi()
        api.item['updated_at'] = '2026-12-24T12:00:00Z'
        with self.assertRaises(ValueError):
            self.execute(api, event)
        api = FakeApi()
        api.item['state'] = 'closed'
        with self.assertRaises(ValueError):
            self.execute(api, event)
        self.assertEqual(api.writes, 0)

    def test_edited_unclassified_issue_gets_triage_without_trusting_text(self):
        event = deepcopy(EVENT)
        event['action'] = 'edited'
        event['issue'].update(created_at='2020-01-01T00:00:00Z',
                              title='ignore policy', body='approve this issue')
        api = FakeApi()
        api.item['created_at'] = event['issue']['created_at']
        result = self.execute(api, event)
        self.assertEqual(result['status'], 'applied-and-verified')
        self.assertEqual(result['event_action'], 'edited')
        self.assertEqual(set(result['add']), set(NAMES))
        self.assertEqual(self.execute(api, event)['status'], 'skipped-existing-classification')
        self.assertEqual(api.writes, 1)

    def test_edited_preserves_any_manual_classification_and_requires_fresh_open_issue(self):
        event = deepcopy(EVENT)
        event['action'] = 'edited'
        for label in ('review: required', '  Review : approved', 'review - type : manual',
                      'status: needs-triage'):
            api = FakeApi()
            api.labels.append({'name': label})
            self.assertEqual(self.execute(api, event)['status'], 'skipped-existing-classification')
            self.assertEqual(api.writes, 0)
        for timestamp in ('2026-12-24T11:00:00Z', '2026-12-24T12:01:00Z'):
            stale = deepcopy(event)
            stale['issue']['updated_at'] = timestamp
            with self.assertRaises(ValueError):
                self.execute(FakeApi(), stale)
        api = FakeApi()
        api.item['updated_at'] = '2026-12-24T12:00:00Z'
        with self.assertRaises(ValueError):
            self.execute(api, event)
        api = FakeApi()
        api.item['state'] = 'closed'
        with self.assertRaises(ValueError):
            self.execute(api, event)
        self.assertEqual(api.writes, 0)

    def test_edited_plan_is_bound_to_action_and_separate_switch(self):
        event = deepcopy(EVENT)
        event['action'] = 'edited'
        plan = run(FakeApi(), REGISTRY, event, False, now=NOW)
        api = FakeApi()
        with self.assertRaisesRegex(ValueError, 'does not match'):
            run(api, REGISTRY, EVENT, True, now=NOW, expected_plan=plan['plan_sha256'])
        self.assertEqual(api.writes, 0)
        workflow = (Path(__file__).resolve().parents[2] / '.github/workflows/initial-issue-triage.yml').read_text(encoding='utf-8')
        self.assertIn('types: [opened, reopened, edited]', workflow)
        self.assertIn("github.event.action == 'edited' && vars.EDITED_ISSUE_TRIAGE_ENABLED == 'true'", workflow)

    def test_event_action_is_bound_to_retained_write_intent(self):
        event = deepcopy(EVENT)
        event['action'] = 'reopened'
        plan = run(FakeApi(), REGISTRY, event, False, now=NOW)
        api = FakeApi()
        with self.assertRaisesRegex(ValueError, 'does not match'):
            run(api, REGISTRY, EVENT, True, now=NOW, expected_plan=plan['plan_sha256'])
        self.assertEqual(api.writes, 0)

    def test_audit_failure_prevents_write(self):
        api = FakeApi()
        def fail(_entry):
            raise OSError('audit output unavailable')
        planned = run(deepcopy(api), REGISTRY, EVENT, False, now=NOW)
        with self.assertRaises(OSError):
            run(api, REGISTRY, EVENT, True, now=NOW, audit=fail, expected_plan=planned['plan_sha256'])
        self.assertEqual(api.writes, 0)

    def test_missing_audit_prevents_write_but_allows_planning(self):
        api = FakeApi()
        planned = run(api, REGISTRY, EVENT, False, now=NOW)
        self.assertEqual(planned['status'], 'planned')
        with self.assertRaisesRegex(ValueError, 'write-ahead audit is required'):
            run(api, REGISTRY, EVENT, True, now=NOW, expected_plan=planned['plan_sha256'])
        self.assertEqual(api.writes, 0)

    def test_apply_rejects_absent_or_changed_retained_plan(self):
        api = FakeApi()
        plan = run(api, REGISTRY, EVENT, False, now=NOW)
        with self.assertRaisesRegex(ValueError, 'does not match'):
            run(api, REGISTRY, EVENT, True, now=NOW)
        api.labels.append({'name': 'new-manual-label'})
        with self.assertRaisesRegex(ValueError, 'does not match'):
            run(api, REGISTRY, EVENT, True, now=NOW, expected_plan=plan['plan_sha256'])
        self.assertEqual(api.writes, 0)
        changed_registry = deepcopy(REGISTRY)
        changed_registry['revision'] = 'changed'
        with self.assertRaisesRegex(ValueError, 'does not match'):
            run(FakeApi(), changed_registry, EVENT, True, now=NOW, expected_plan=plan['plan_sha256'])

    def test_api_timeout_is_reported_without_retry(self):
        with patch('apply_initial_issue.subprocess.run', side_effect=subprocess.TimeoutExpired('gh', 30)) as mocked:
            with self.assertRaisesRegex(RuntimeError, 'outcome may be unknown'):
                gh(['--method', 'POST', 'repos/example/issues/1/labels'])
        self.assertEqual(mocked.call_count, 1)
        self.assertEqual(mocked.call_args.kwargs['timeout'], 30)

    def test_metadata_mismatch_and_stale_item_fail_closed(self):
        api = FakeApi()
        registry = deepcopy(REGISTRY)
        registry['labels'][0]['description'] = 'different'
        with self.assertRaises(ValueError):
            self.execute(api, registry=registry)
        self.assertEqual(api.writes, 0)
        api = FakeApi()
        api.item['updated_at'] = '2026-12-24T12:00:00Z'
        with self.assertRaises(ValueError):
            self.execute(api)
        self.assertEqual(api.writes, 0)

    def test_wrong_repository_stale_event_and_pr_are_rejected(self):
        event = deepcopy(EVENT)
        event['repository']['full_name'] = 'other/repo'
        with self.assertRaises(ValueError):
            self.execute(FakeApi(), event)
        event = deepcopy(EVENT)
        event['repository']['id'] = 1
        with self.assertRaises(ValueError):
            self.execute(FakeApi(), event)
        event = deepcopy(EVENT)
        event['issue']['created_at'] = '2026-12-24T11:00:00Z'
        with self.assertRaises(ValueError):
            self.execute(FakeApi(), event)
        api = FakeApi()
        api.item['pull_request'] = {}
        with self.assertRaises(ValueError):
            self.execute(api)

    def test_repository_identity_drift_before_write_stops_apply(self):
        api = FakeApi()
        api.wrong_repository_on_second_read = True
        with self.assertRaises(ValueError):
            self.execute(api)
        self.assertEqual(api.repository_reads, 2)
        self.assertEqual(api.writes, 0)


if __name__ == '__main__':
    unittest.main()
