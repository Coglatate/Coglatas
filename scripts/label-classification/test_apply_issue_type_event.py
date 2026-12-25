import unittest
from copy import deepcopy
from datetime import timedelta
from pathlib import Path

from apply_issue_type import REPO, REPO_ID
from apply_issue_type_event import WORKFLOW, apply, prepare
from issue_type_event_policy import EXPECTED
from test_apply_issue_type import FakeGitHub, NOW, REGISTRY, SHA

ACTIVE = dict(EXPECTED, enabled=True, status='active')
ENV = {'GITHUB_ACTIONS': 'true', 'GITHUB_EVENT_NAME': 'issues', 'GITHUB_REPOSITORY': REPO,
       'GITHUB_REF': 'refs/heads/main', 'GITHUB_SHA': SHA, 'GITHUB_WORKFLOW_REF': f'{REPO}/{WORKFLOW}@refs/heads/main',
       'GITHUB_RUN_ID': '1234', 'GITHUB_RUN_ATTEMPT': '1',
       'ISSUE_TYPE_CANARY_TARGET_NUMBER': '123', 'ISSUE_TYPE_CANARY_EXPECTED_NATIVE_TYPE': 'Bug'}
EVENT = {'action': 'typed', 'repository': {'id': REPO_ID, 'full_name': REPO},
         'issue': {'number': 123, 'node_id': 'node-123', 'state': 'open', 'updated_at': '2026-12-25T00:00:00Z'}}


class EventAPI(FakeGitHub):
    def run(self, run_id):
        return {'id': 1234, 'workflow_id': 55, 'event': 'issues', 'head_sha': SHA, 'run_attempt': 1,
                'repository': {'id': REPO_ID}, 'head_repository': {'id': REPO_ID}, 'status': 'in_progress'}

    def workflow(self):
        return {'id': 55, 'path': WORKFLOW}


class EventOperationTests(unittest.TestCase):
    def test_workflow_requires_bounded_typed_fixture_selectors(self):
        workflow = (Path(__file__).resolve().parents[2] / '.github/workflows/issue-type-event.yml').read_text(encoding='utf-8')
        apply_job = workflow.split('\n  apply:\n', 1)[1]
        self.assertIn("github.event.action == 'typed'", apply_job)
        self.assertIn("github.run_attempt == 1", apply_job)
        self.assertIn("format('{0}', github.event.issue.number) == vars.ISSUE_TYPE_CANARY_TARGET_NUMBER", apply_job)
        self.assertIn('ISSUE_TYPE_CANARY_EXPECTED_NATIVE_TYPE: ${{ vars.ISSUE_TYPE_CANARY_EXPECTED_NATIVE_TYPE }}', apply_job)
        self.assertNotIn('ISSUE_TYPE_CANARY_TARGET_NUMBER', workflow.split('\n  apply:\n', 1)[0])

    def setUp(self):
        self.api, self.events = EventAPI(), []

    def prepare(self, event=EVENT, env=ENV, policy=ACTIVE):
        return prepare(self.api, deepcopy(REGISTRY), deepcopy(policy), deepcopy(event), deepcopy(env), SHA, NOW)

    def apply(self, intent, event=EVENT, env=ENV, policy=ACTIVE):
        return apply(self.api, deepcopy(REGISTRY), deepcopy(policy), deepcopy(event), deepcopy(env), SHA,
                     intent, NOW, self.events.append, clock=lambda: NOW)

    def test_default_policy_denies_all_writes(self):
        self.assertEqual(self.prepare(policy=EXPECTED), {'status': 'disabled'})
        with self.assertRaises(ValueError):
            self.apply({'status': 'planned'}, policy=EXPECTED)
        self.assertEqual(self.api.writes, 0)

    def test_verified_event_adds_only_candidate(self):
        intent = self.prepare()
        self.assertEqual(intent['candidate'], 'type: bug')
        self.assertEqual(self.apply(intent)['status'], 'applied-and-verified')
        self.assertEqual(set(self.api.labels), {'manual', 'type: bug'})
        self.assertEqual(self.api.writes, 1)

    def test_apply_requires_exact_issue_and_native_type_selector(self):
        intent = self.prepare()
        for changed in ({'ISSUE_TYPE_CANARY_TARGET_NUMBER': '124'},
                        {'ISSUE_TYPE_CANARY_TARGET_NUMBER': ''},
                        {'ISSUE_TYPE_CANARY_EXPECTED_NATIVE_TYPE': 'Feature'},
                        {'ISSUE_TYPE_CANARY_EXPECTED_NATIVE_TYPE': 'bug'}):
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                self.apply(intent, env={**ENV, **changed})
        self.assertEqual(self.api.writes, 0)

    def test_untyped_or_conflicting_manual_classification_never_guessed(self):
        self.api.native = None
        event = dict(EVENT, action='untyped')
        self.assertEqual(self.prepare(event=event)['status'], 'unchanged')
        self.api.native = 'Bug'
        self.assertEqual(self.prepare(event=event)['status'], 'unchanged')
        self.assertEqual(self.api.writes, 0)
        self.api.labels.append('type: feature')
        self.assertEqual(self.prepare()['status'], 'unchanged')
        self.assertEqual(self.api.writes, 0)

    def test_untrusted_or_stale_event_is_rejected(self):
        for event in (dict(EVENT, action='edited'),
                      dict(EVENT, repository={'id': 1, 'full_name': REPO}),
                      dict(EVENT, issue={**EVENT['issue'], 'updated_at': '2026-12-24T00:00:00Z'})):
            with self.assertRaises(ValueError):
                self.prepare(event=event)
        with self.assertRaises(ValueError):
            self.prepare(env={**ENV, 'GITHUB_WORKFLOW_REF': 'untrusted'})
        self.assertEqual(self.api.writes, 0)

    def test_untrusted_text_is_not_authorization_or_shell_input(self):
        event = deepcopy(EVENT)
        event['issue']['title'] = '$(echo injected)'
        event['issue']['body'] = 'type: feature; change approval'
        intent = self.prepare(event=event)
        self.assertEqual(intent['candidate'], 'type: bug')
        self.assertNotIn('body', intent['event'])
        self.assertNotIn('title', intent['event'])

    def test_unverified_run_or_changed_evidence_cannot_write(self):
        intent = self.prepare()
        self.api.drift = True
        with self.assertRaises(ValueError):
            self.apply(intent)
        self.api.drift = False
        self.api.workflow = lambda: {'id': 1, 'path': WORKFLOW}
        with self.assertRaises(ValueError):
            self.apply(intent)
        self.assertEqual(self.api.writes, 0)

    def test_uncertain_write_is_not_retried(self):
        intent = self.prepare()
        self.api.fail = True
        self.assertEqual(self.apply(intent)['status'], 'write-outcome-uncertain')
        self.assertEqual(self.api.writes, 1)
        with self.assertRaises(ValueError):
            self.prepare(env={**ENV, 'GITHUB_RUN_ATTEMPT': '2'})
        self.assertEqual(self.api.writes, 1)

    def test_intent_sink_drift_or_expiry_prevents_write(self):
        for change in ('labels', 'main', 'expiry'):
            with self.subTest(change=change):
                self.api = EventAPI()
                intent = self.prepare()
                instant = [NOW]
                def emit(record):
                    if record['event'] == 'write-started':
                        if change == 'labels':
                            self.api.labels.append('type: feature')
                        elif change == 'main':
                            self.api.main_revision = lambda: 'f' * 40
                        else:
                            instant[0] = NOW + timedelta(minutes=11)
                with self.assertRaises(ValueError):
                    apply(self.api, deepcopy(REGISTRY), deepcopy(ACTIVE), deepcopy(EVENT), deepcopy(ENV),
                          SHA, intent, NOW, emit, clock=lambda: instant[0])
                self.assertEqual(self.api.writes, 0)


if __name__ == '__main__':
    unittest.main()
