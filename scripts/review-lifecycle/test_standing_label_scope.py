import unittest
from copy import deepcopy

from standing_label_scope import FAMILIES, REPOSITORY_ID, fingerprint, verify_scope


def sample(family):
    kind, state, labels = FAMILIES[family]
    policy = {'schemaVersion': 1, 'repositoryId': REPOSITORY_ID, 'family': family, 'writer': 'approved-worker',
              'sourceSha256': 'a' * 64, 'registrySha256': 'b' * 64, 'operation': 'add', 'labels': sorted(labels),
              'maxLabels': 1, 'startsAt': 1000, 'expiresAt': 2000, 'limits': [1, 4, 12], 'excludeNumbers': [55]}
    operation = {'number': 1, 'kind': kind, 'state': state, 'additions': sorted(labels)[:1], 'draft': False}
    return policy, operation


class StandingScopeTests(unittest.TestCase):
    def verify(self, policy, operation, **overrides):
        args = {'writer': 'approved-worker', 'source_sha': 'a' * 64, 'registry_sha': 'b' * 64,
                'operation': operation, 'now': 1200}
        expected = overrides.pop('expected_digest', fingerprint(policy))
        return verify_scope(policy, expected, **(args | overrides))

    def test_every_family_can_bind_its_exact_operations(self):
        for family in FAMILIES:
            with self.subTest(family=family):
                policy, operation = sample(family)
                self.assertEqual(self.verify(policy, operation), {900: 1, 3600: 4, 86400: 12})

    def test_technical_scope_can_bind_two_owned_components(self):
        policy, operation = sample('technical-pr')
        policy['maxLabels'] = 2
        operation['additions'] = ['component: export', 'component: realtime']
        self.assertEqual(self.verify(policy, operation)[900], 1)

    def test_reviewed_technical_owner_can_cover_draft_evidence(self):
        policy, operation = sample('technical-pr')
        self.assertIn('tech: angular', policy['labels'])
        operation.update(additions=['tech: angular'], draft=True)
        self.assertEqual(self.verify(policy, operation)[900], 1)
        policy['maxLabels'] = 9
        with self.assertRaisesRegex(ValueError, 'cardinality'):
            self.verify(policy, operation)

    def test_unrecognized_or_sensitive_labels_are_rejected(self):
        policy, operation = sample('technical-pr')
        for label in ('control: do-not-merge', 'priority: p0', 'review: approved', 'type: feature'):
            with self.subTest(label=label), self.assertRaisesRegex(ValueError, 'addition set'):
                self.verify(policy, operation | {'additions': [label]})

    def test_native_issue_type_does_not_authorize_two_work_types(self):
        policy, operation = sample('native-issue-type')
        policy['maxLabels'] = 2
        with self.assertRaisesRegex(ValueError, 'cardinality'):
            self.verify(policy, operation)

    def test_policy_mismatch_and_expiry_fail_closed(self):
        policy, operation = sample('initial-pr')
        wrong_grant = deepcopy(policy)
        wrong_grant['limits'] = [2, 4, 12]
        for overrides in ({'expected_digest': fingerprint(wrong_grant)}, {'writer': 'other'},
                          {'source_sha': 'c' * 64}, {'registry_sha': 'c' * 64}, {'now': 2000}):
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                self.verify(policy, operation, **overrides)
        with self.assertRaisesRegex(ValueError, 'limits'):
            self.verify(wrong_grant, operation)

    def test_quarantine_drafts_and_wrong_states_are_excluded(self):
        policy, operation = sample('initial-pr')
        for changes in ({'number': 55}, {'number': 2596}, {'number': 3690}, {'draft': True}, {'state': 'closed'}):
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'item is outside'):
                self.verify(policy, operation | changes)
