import copy
import unittest

from validate import LABEL_DIR, read_json, validate
from ownership import is_owner


REVIEWED_AREAS = {
    'area: administration',
    'area: conversation',
    'area: files',
    'area: forms',
    'area: iam',
    'area: integration',
    'area: notification',
    'area: project',
    'area: project-ide',
    'area: search',
    'area: task',
    'area: tenant',
    'area: workspace',
}


class RegistryValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.registry = read_json(LABEL_DIR / 'registry.json')
        cls.dispositions = read_json(LABEL_DIR / 'legacy-dispositions.json')
        cls.registry_schema = read_json(LABEL_DIR / 'registry.schema.json')
        cls.dispositions_schema = read_json(LABEL_DIR / 'legacy-dispositions.schema.json')

    def check(self, registry=None, dispositions=None, observed=None):
        return validate(registry or self.registry, dispositions or self.dispositions,
                        self.registry_schema, self.dispositions_schema, observed)

    def test_snapshot_is_valid_and_has_no_approved_mutations(self):
        self.assertEqual(self.check(), [])
        self.assertTrue(all(not item['mutationApproved'] for item in self.dispositions['entries']))
        self.assertEqual(
            {name for name, policy in self.registry['namespacePolicies'].items() if policy['autoAssignable']},
            {'area', 'component'},
        )

    def test_automation_owner_is_limited_to_explicit_active_labels(self):
        owned = {item['name'] for item in self.registry['labels'] if item.get('automationOwner')}
        self.assertEqual(owned, {'review: required', 'review-type: triage', 'status: needs-triage',
                                 'review-attention: outstanding-request', 'review-attention: unresolved-conversations',
                                 'component: export', 'component: realtime', 'type: bug', 'type: feature'} | REVIEWED_AREAS)
        registry = copy.deepcopy(self.registry)
        for name in ('type: bug', 'type: feature'):
            entry = next(item for item in registry['labels'] if item['name'] == name)
            entry['lifecycle'] = 'active'
            entry['automationOwner'] = 'issue-type-classifier'
        self.assertEqual(self.check(registry), [])
        bad = copy.deepcopy(registry)
        bad['namespacePolicies']['type']['autoAssignable'] = True
        self.assertTrue(any('invalid automated label ownership' in error for error in self.check(bad)))
        bad = copy.deepcopy(registry)
        extra = next(item for item in bad['labels'] if item['name'] == 'type: dependency')
        extra['lifecycle'] = 'active'
        extra['automationOwner'] = 'issue-type-classifier'
        self.assertTrue(any('invalid automated label ownership' in error for error in self.check(bad)))
        registry = copy.deepcopy(self.registry)
        next(item for item in registry['labels'] if item['name'] == 'review: required')['lifecycle'] = 'proposed'
        self.assertTrue(any('invalid automated label ownership' in error for error in self.check(registry)))
        registry = copy.deepcopy(self.registry)
        next(item for item in registry['labels'] if item['name'] == 'control: do-not-merge')['automationOwner'] = 'initial-issue-triage'
        self.assertTrue(any('invalid automated label ownership' in error for error in self.check(registry)))
        registry = copy.deepcopy(self.registry)
        next(item for item in registry['labels'] if item['name'] == 'review-attention: outstanding-request')['automationOwner'] = 'review-thread-attention'
        self.assertTrue(any('invalid automated label ownership' in error for error in self.check(registry)))

    def test_pr_path_classifier_ownership_is_limited_to_reviewed_paths(self):
        self.assertEqual(
            {item['name'] for item in self.registry['labels'] if item.get('automationOwner') == 'pr-path-classifier'},
            {'component: export', 'component: realtime'} | REVIEWED_AREAS,
        )
        registry = copy.deepcopy(self.registry)
        other = next(item for item in registry['labels'] if item['name'] == 'component: authentication')
        other['lifecycle'] = 'active'
        other['automationOwner'] = 'pr-path-classifier'
        self.assertIn('invalid automated label ownership: component: authentication', self.check(registry))
        other = next(item for item in registry['labels'] if item['name'] == 'area: core')
        other['automationOwner'] = 'pr-path-classifier'
        self.assertIn('invalid automated label ownership: area: core', self.check(registry))
        rules = read_json(LABEL_DIR.parent.parent / 'scripts/label-classification/rules.json')
        rule_names = {name for rule in rules['rules'] for name in rule['labels'] if name.startswith('area: ')}
        self.assertEqual(rule_names, REVIEWED_AREAS)

    def test_shared_ownership_is_exact_and_keeps_issue_owner(self):
        label = next(item for item in self.registry['labels'] if item['name'] == 'review: required')
        self.assertEqual(label['automationOwner'], 'initial-issue-triage')
        self.assertTrue(is_owner(label, 'initial-issue-triage'))
        self.assertTrue(is_owner(label, 'initial-pr-triage'))
        self.assertFalse(is_owner(label, 'review-thread-attention'))
        for invalid in (['initial-pr-triage'], ['initial-issue-triage', 'initial-issue-triage'],
                        ['initial-issue-triage', 'unknown'], []):
            registry = copy.deepcopy(self.registry)
            candidate = next(item for item in registry['labels'] if item['name'] == 'review: required')
            candidate['automationOwners'] = invalid
            self.assertTrue(self.check(registry))
            self.assertFalse(is_owner(candidate, 'initial-pr-triage'))
        registry = copy.deepcopy(self.registry)
        candidate = next(item for item in registry['labels'] if item['name'] == 'review-type: triage')
        candidate['automationOwners'] = ['initial-issue-triage', 'initial-pr-triage']
        self.assertTrue(any('invalid shared automated label ownership' in error for error in self.check(registry)))
        self.assertFalse(is_owner(candidate, 'initial-pr-triage'))
        registry = copy.deepcopy(self.registry)
        candidate = next(item for item in registry['labels'] if item['name'] == 'review: required')
        candidate.pop('automationOwners')
        self.assertFalse(is_owner(candidate, 'initial-pr-triage'))
        self.assertFalse(is_owner({'name': 'control: do-not-merge', 'automationOwner': 'unknown'}, 'unknown'))
        self.assertFalse(is_owner({'name': [], 'automationOwner': 'unknown'}, 'unknown'))
        self.assertFalse(is_owner({'name': 'review: required', 'automationOwner': 'initial-issue-triage',
                                   'automationOwners': ['initial-pr-triage', {}]}, 'initial-pr-triage'))

    def test_bad_schema_fields_and_duplicate_names_are_rejected(self):
        registry = copy.deepcopy(self.registry)
        registry['labels'][0]['description'] = ''
        self.assertTrue(any('description' in error for error in self.check(registry)))
        registry = copy.deepcopy(self.registry)
        registry['labels'].append(copy.deepcopy(registry['labels'][0]))
        self.assertTrue(any('duplicate canonical' in error for error in self.check(registry)))
        registry = copy.deepcopy(self.registry)
        registry['namespacePolicies']['ci']['color'] = 'zzzzzz'
        self.assertTrue(any('color' in error for error in self.check(registry)))

    def test_namespace_and_alias_invariants(self):
        registry = copy.deepcopy(self.registry)
        registry['labels'][0]['namespace'] = 'area'
        self.assertTrue(any('namespace mismatch' in error for error in self.check(registry)))
        registry = copy.deepcopy(self.registry)
        registry['labels'][0]['aliases'] = [registry['labels'][1]['name'].upper()]
        self.assertTrue(any('collide' in error for error in self.check(registry)))

    def test_control_and_derived_policies_fail_closed(self):
        registry = copy.deepcopy(self.registry)
        registry['namespacePolicies']['control']['autoAssignable'] = True
        registry['namespacePolicies']['review']['manualAssignable'] = True
        errors = self.check(registry)
        self.assertTrue(any('protected namespace' in error for error in errors))
        self.assertTrue(any('derived namespace' in error for error in errors))
        registry['namespacePolicies']['review']['cardinality'] = 'multiple'
        self.assertTrue(any('exactly one' in error for error in self.check(registry)))

    def test_migration_targets_and_protected_labels(self):
        dispositions = copy.deepcopy(self.dispositions)
        dispositions['entries'][0]['suggestedTargets'] = ['type: nonexistent']
        next(item for item in dispositions['entries'] if item['name'] == 'Do-Not-Merge')['disposition'] = 'investigate'
        errors = self.check(dispositions=dispositions)
        self.assertTrue(any('unknown target' in error for error in errors))
        self.assertTrue(any('must be retained' in error for error in errors))
        dispositions = copy.deepcopy(self.dispositions)
        next(item for item in dispositions['entries'] if item['name'] == 'ci')['disposition'] = 'investigate'
        self.assertTrue(any('must be retained: ci' in error for error in self.check(dispositions=dispositions)))
        next(item for item in dispositions['entries'] if item['name'] == 'ci')['name'] = 'CI'
        self.assertTrue(any('must be retained: CI' in error for error in self.check(dispositions=dispositions)))
        for legacy in ('dependencies', 'security'):
            with self.subTest(legacy=legacy):
                dispositions = copy.deepcopy(self.dispositions)
                next(item for item in dispositions['entries'] if item['name'] == legacy)['disposition'] = 'investigate'
                self.assertTrue(any(f'must be retained: {legacy}' in error for error in self.check(dispositions=dispositions)))

    def test_snapshot_drift_is_reported(self):
        observed = [x['name'] for x in self.dispositions['entries']]
        self.assertEqual(self.check(observed=observed), [])
        errors = self.check(observed=observed + ['new-label'])
        self.assertTrue(any('missing a disposition' in error for error in errors))
        errors = self.check(observed=observed[1:])
        self.assertTrue(any('absent from observed snapshot' in error for error in errors))


if __name__ == '__main__':
    unittest.main()
