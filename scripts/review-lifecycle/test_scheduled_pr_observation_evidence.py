import hashlib
import io
import json
import unittest
from zipfile import ZipFile

from apply_initial_pr import LABEL, REPOSITORY, REPOSITORY_ID
from lifecycle_additive_ledger import digest
from scheduled_pr_observation_evidence import WORKFLOW_ID, WORKFLOW_PATH, verify, verify_live


class ScheduledObservationEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.revision = 'a' * 40
        repository = {'id': REPOSITORY_ID, 'full_name': REPOSITORY}
        self.run = {'id': 25, 'workflow_id': WORKFLOW_ID, 'path': WORKFLOW_PATH, 'event': 'schedule',
                    'head_branch': 'main', 'head_sha': self.revision, 'run_attempt': 1,
                    'status': 'completed', 'conclusion': 'success', 'repository': repository,
                    'head_repository': repository}
        self.artifact = {'id': 26, 'name': 'initial-pr-observation-25-1', 'expired': False,
                         'workflow_run': {'id': 25, 'repository_id': REPOSITORY_ID,
                                          'head_repository_id': REPOSITORY_ID, 'head_branch': 'main',
                                          'head_sha': self.revision}}
        self.plan = {'status': 'planned', 'number': 7, 'repositoryId': REPOSITORY_ID,
                     'mainSha': self.revision, 'add': [LABEL]}
        self.plan['planSha256'] = digest(self.plan)
        self.document = {'mainSha': self.revision, 'result': {'status': 'observed', 'window': 5,
                         'numbers': [7], 'observations': [{'number': 7, 'result': self.plan}]}}

    def archive(self):
        output = io.BytesIO()
        with ZipFile(output, 'w') as archive:
            archive.writestr('initial-pr-observation.json', json.dumps(self.document))
        data = output.getvalue()
        self.artifact['digest'] = 'sha256:' + hashlib.sha256(data).hexdigest()
        return data

    def test_returns_plan_from_first_attempt_scheduled_artifact(self):
        self.assertEqual(verify(self.run, self.artifact, self.archive())['candidates'], [self.plan])

    def test_manual_or_rerun_metadata_cannot_supply_scheduled_candidate(self):
        for key, value in [('event', 'workflow_dispatch'), ('run_attempt', 2)]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'eligible scheduled'):
                verify({**self.run, key: value}, self.artifact, self.archive())

    def test_artifact_from_other_run_or_changed_bytes_rejected(self):
        data = self.archive()
        with self.assertRaisesRegex(ValueError, 'does not match'):
            verify(self.run, self.artifact, data + b'x')
        self.artifact['workflow_run']['id'] = 27
        with self.assertRaisesRegex(ValueError, 'does not match'):
            verify(self.run, self.artifact, data)

    def test_live_lookup_is_scoped_to_requested_repository_and_ids(self):
        data = self.archive()
        endpoints = {f'repos/{REPOSITORY}/actions/runs/25': self.run,
                     f'repos/{REPOSITORY}/actions/artifacts/26': self.artifact}
        self.assertEqual(verify_live(25, 26, data, lambda args: endpoints[args[0]])['candidates'], [self.plan])
        self.artifact['id'] = 28
        with self.assertRaisesRegex(ValueError, 'requested IDs'):
            verify_live(25, 26, data, lambda args: endpoints[args[0]])

    def test_plan_cannot_name_a_different_target_or_label(self):
        for key, value in [('number', 8), ('add', ['review: approved'])]:
            original = self.plan.copy()
            self.plan[key] = value
            self.plan.pop('planSha256')
            self.plan['planSha256'] = digest(self.plan)
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'scheduled target'):
                verify(self.run, self.artifact, self.archive())
            self.plan.update(original)
