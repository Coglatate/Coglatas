import unittest
from copy import deepcopy

from pr_technical_migration import build_plan, eligible, plan_item, verify_plan
from validate import LABEL_DIR, read_json
from pr_component_migration import CLASSIFIER_DIR


class TechnicalMigrationTests(unittest.TestCase):
    def setUp(self):
        self.registry = read_json(LABEL_DIR / 'registry.json')
        self.dispositions = read_json(LABEL_DIR / 'legacy-dispositions.json')
        self.rules = read_json(CLASSIFIER_DIR / 'rules.json')
        self.native = {'number': 81, 'id': 'PR_native', 'state': 'open', 'draft': False,
                       'updatedAt': '2026-12-26T02:00:00Z', 'head': 'a' * 40, 'base': 'b' * 40,
                       'authorId': 1, 'authorLogin': 'contributor', 'authorType': 'User', 'fileCount': 1,
                       'paths': ['frontend/src/app/home.ts'], 'labels': ['manual']}
        self.add = ['layer: frontend', 'tech: angular', 'tech: typescript']

    def candidates(self):
        return eligible(self.native, 81, self.native['state'], self.registry, self.dispositions, self.rules)

    def test_exact_plan_supports_coherent_labels_across_and_within_namespaces(self):
        live = [{'name': item['name'], 'description': item['description'],
                 'color': self.registry['namespacePolicies'][item['namespace']]['color']}
                for item in self.registry['labels'] if item['name'] in self.add]
        plan = build_plan([{'number': 81, 'add': self.add, 'native': self.native}], 'open', 'c' * 40,
                          self.registry, self.dispositions, self.rules, live)
        self.assertEqual(plan['items'][0]['add'], self.add)
        self.assertEqual(plan['items'][0]['preState']['labels'], ['manual'])
        changed = deepcopy(plan)
        changed['items'][0]['native']['head'] = 'e' * 40
        with self.assertRaises(ValueError):
            verify_plan(changed, self.registry, self.dispositions, plan['planSha256'], rules=self.rules)
        drifted_registry = deepcopy(self.registry)
        definition = next(row for row in drifted_registry['labels'] if row['name'] == self.add[0])
        definition['description'] = 'Changed canonical metadata'
        with self.assertRaisesRegex(ValueError, 'registry scope drifted'):
            verify_plan(plan, drifted_registry, self.dispositions, plan['planSha256'], rules=self.rules)
        live[0]['color'] = 'ffffff'
        with self.assertRaisesRegex(ValueError, 'live definitions'):
            build_plan([{'number': 81, 'add': self.add, 'native': self.native}], 'open', 'c' * 40,
                       self.registry, self.dispositions, self.rules, live)

    def test_manual_namespace_conflict_holds_only_that_namespace(self):
        self.native['labels'] = ['layer: backend']
        candidates = self.candidates()
        self.assertNotIn('layer: frontend', candidates)
        self.assertIn('tech: angular', candidates)

    def test_present_label_and_protected_scope_are_excluded(self):
        self.native['labels'] = ['tech: angular']
        self.assertNotIn('tech: angular', self.candidates())
        self.assertIn('tech: typescript', self.candidates())
        with self.assertRaisesRegex(ValueError, 'lacks applicable evidence'):
            plan_item(81, ['control: do-not-merge'], self.native, 'open',
                      self.registry, self.dispositions, self.rules)

    def test_closed_pr_needs_legacy_and_native_evidence(self):
        self.native['state'] = 'closed'
        self.assertEqual(self.candidates(), {})
        self.native['labels'] = ['typescript']
        self.dispositions['entries'].append({'name': 'typescript', 'suggestedTargets': ['tech: typescript']})
        self.assertEqual(set(self.candidates()), {'tech: typescript'})
        self.native['paths'] = ['docs/readme.md']
        self.assertEqual(self.candidates(), {})

    def test_operator_preserves_native_draft_state_without_assigning_review_status(self):
        self.native['draft'] = True
        item = plan_item(81, self.add, self.native, 'open', self.registry, self.dispositions, self.rules)
        self.assertIs(item['native']['draft'], True)
        self.assertEqual(item['add'], self.add)

    def test_held_prs_and_incomplete_files_are_ineligible(self):
        with self.assertRaisesRegex(ValueError, 'held'):
            eligible(self.native, 245, 'closed', self.registry, self.dispositions, self.rules)
        self.native['fileCount'] = 2
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            self.candidates()
