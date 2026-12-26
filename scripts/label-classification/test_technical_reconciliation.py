from pathlib import Path
import json
import unittest

from technical_reconciliation import assess

ROOT = Path(__file__).resolve().parents[2]
RULES = json.loads((ROOT / 'scripts/label-classification/rules.json').read_text(encoding='utf-8'))
REGISTRY = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))


class TechnicalReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.previous = {'number': 9, 'id': 'PR_node', 'head': 'a' * 40, 'base': 'b' * 40,
                         'fileCount': 1, 'paths': ['frontend/src/app/home.ts'], 'labels': ['tech: angular', 'ci', 'team: manual']}
        self.current = dict(self.previous, head='c' * 40, paths=['scripts/ci/report.py'])

    def test_detects_changed_revision_stale_evidence_and_missing_classification(self):
        report = assess(self.current, REGISTRY, RULES, previous=self.previous)
        self.assertTrue(report['changedRevision'])
        self.assertEqual(report['staleEvidence'], ['tech: angular'])
        self.assertEqual(report['namespaceConflicts'], {'tech': ['tech: angular']})
        self.assertIn('ci: workflow-maintenance', report['missingCandidates'])
        self.assertEqual(report['preserveLabels'], sorted(self.current['labels']))

    def test_uncertain_intent_fences_even_independent_additions(self):
        report = assess(self.current, REGISTRY, RULES, unresolved_intent=True)
        self.assertTrue(report['blockedByUncertainIntent'])
        self.assertEqual(report['missingCandidates'], {})
        self.assertEqual(report['preserveLabels'], sorted(self.current['labels']))

    def test_unclassified_manual_technology_peers_block_new_technology_candidates(self):
        current = dict(self.previous, labels=[' TeCh : manual '])
        report = assess(current, REGISTRY, RULES)
        self.assertEqual(report['namespaceConflicts'], {'tech': [' TeCh : manual ']})
        self.assertFalse(any(name.startswith('tech: ') for name in report['missingCandidates']))
        self.assertEqual(report['staleEvidence'], [])

    def test_partial_path_snapshot_cannot_create_reconciliation_candidates(self):
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            assess(dict(self.current, fileCount=5), REGISTRY, RULES)

    def test_stale_snapshot_from_unrelated_pr_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'different item'):
            assess(self.current, REGISTRY, RULES, previous=dict(self.previous, id='other'))
