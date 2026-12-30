"""Tests for the ordinary PR qualification report's evidence boundaries."""
import unittest

from tier1_qualification import HERE, ROOT, inputs, load, records, report

LABEL = 'component: export'


class QualificationReportTests(unittest.TestCase):
    def setUp(self):
        self.registry, self.rules, self.policy = inputs()
        self.dispositions = load(ROOT / '.github/labels/legacy-dispositions.json')
        entry = next(row for row in self.registry['labels'] if row['name'] == LABEL)
        scope = self.registry['namespacePolicies'][entry['namespace']]
        self.live_definition = {'name': LABEL, 'description': entry['description'], 'color': scope['color']}

    def rows(self, inventory):
        matrix = report(self.registry, self.rules, self.policy, self.dispositions, inventory)
        return {row['name']: row for row in matrix['labels']}

    def test_admission_and_live_metadata_jointly_determine_eligibility(self):
        exact = self.live_definition
        unreviewed = self.rows([exact])[LABEL]
        self.assertEqual(unreviewed['liveDefinition'], 'exact')
        self.assertFalse(unreviewed['ordinaryAdmissionReviewed'])
        self.assertFalse(unreviewed['productionEligible'])

        self.policy['admissions'][LABEL] = {
            'fingerprint': unreviewed['admissionFingerprint'],
            'evidence': 'https://github.com/Coglatate/Coglatas/issues/1#fixture',
        }
        cases = (
            ([exact], 'exact', True),
            ([], 'missing', False),
            ([{**exact, 'color': '000001'}], 'drift', False),
            ([{**exact, 'description': 'Changed purpose'}], 'drift', False),
            ([{**exact, 'name': LABEL.upper()}], 'drift', False),
        )
        for inventory, metadata, eligible in cases:
            with self.subTest(inventory=inventory):
                row = self.rows(inventory)[LABEL]
                self.assertEqual(row['classification'], 1)
                self.assertTrue(row['ordinaryAdmissionReviewed'])
                self.assertEqual(row['liveDefinition'], metadata)
                self.assertIs(row['productionEligible'], eligible)

        # The writer still loads only the reviewed admission from records().
        admission = next(row for row in records(self.registry, self.rules, self.policy, self.dispositions)
                         if row['name'] == LABEL)
        self.assertTrue(admission['productionEligible'])

    def test_eligibility_has_ordinary_scope_without_runtime_enablement(self):
        matrix = report(self.registry, self.rules, self.policy, self.dispositions, [self.live_definition])
        self.assertEqual(matrix['productionEligibilityScope'], 'ordinary-pr-label-workflow')
        self.assertEqual(matrix['workflowEnablement'], 'unassessed')

    def test_conditional_review_evidence_remains_tier_two(self):
        sources = {
            'review: completed': 'issue_triage.py',
            'review: deferred': 'native_review_decision.py',
            'review: in-progress': 'issue_triage.py',
            'review: not-required': 'evaluate.py',
            'review-attention: awaiting-author': 'evaluate.py',
            'review-attention: reconciliation-required': 'evaluate.py',
            'review-attention: required-review-missing': 'evaluate.py',
            'review-attention: unassigned': 'issue_triage.py',
        }
        rows = self.rows([])
        for label, filename in sources.items():
            with self.subTest(label=label):
                row = rows[label]
                self.assertEqual(row['classification'], 3)
                self.assertEqual(row['risk'], 'tier-2')
                self.assertEqual(row['deterministicEligibility'], 'supported')
                evidence, = row['requiredEvidence']
                self.assertEqual(evidence['source'], f'../review-lifecycle/{filename}')
                self.assertTrue((HERE / evidence['source']).is_file())
                self.assertTrue(evidence['requirement'])
                self.assertFalse(row['ordinaryAdmissionReviewed'])
                self.assertFalse(row['productionEligible'])
