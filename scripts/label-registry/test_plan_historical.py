import unittest
from pathlib import Path

from plan_historical import content_digest, plan
from validate import LABEL_DIR, read_json

REGISTRY = read_json(LABEL_DIR / 'registry.json')
DISPOSITIONS = read_json(LABEL_DIR / 'legacy-dispositions.json')


def item(number, labels, pr=False):
    value = {'number': number, 'state': 'closed', 'labels': [{'name': label} for label in labels]}
    if pr:
        value['pull_request'] = {}
    return value


class HistoricalPlanTests(unittest.TestCase):
    def test_mapping_is_additive_and_evidence_backed(self):
        result = plan(REGISTRY, DISPOSITIONS, [item(1, ['authorization', 'bug'], True)])
        proposal = result['items'][0]
        self.assertEqual(proposal['kind'], 'pull-request')
        self.assertEqual({x['name'] for x in proposal['addCandidates']},
                         {'area: iam', 'component: authorization', 'type: bug'})
        self.assertEqual(proposal['remove'], [])
        self.assertFalse(result['executable'])

    def test_missing_ambiguous_and_provenance_are_flagged(self):
        result = plan(REGISTRY, DISPOSITIONS, [item(1, []), item(2, ['codex']), item(3, ['migration'])])
        self.assertIn('no-existing-labels', result['items'][0]['investigationReasons'])
        self.assertIn('provenance-requires-trusted-actor-metadata', result['items'][1]['investigationReasons'])
        self.assertNotIn('automation: codex', [x['name'] for x in result['items'][1]['addCandidates']])
        self.assertIn('ambiguous-legacy-label', result['items'][2]['investigationReasons'])

    def test_existing_canonical_label_and_unknown(self):
        result = plan(REGISTRY, DISPOSITIONS, [item(1, ['bug', 'type: bug', 'new-label'])])
        self.assertNotIn('type: bug', [x['name'] for x in result['items'][0]['addCandidates']])
        self.assertIn('unmapped-label', result['items'][0]['investigationReasons'])

    def test_conflicting_legacy_priorities_are_withheld_with_evidence(self):
        proposal = plan(REGISTRY, DISPOSITIONS, [item(1, ['P0', 'p1', 'bug'])])['items'][0]
        self.assertEqual([value['name'] for value in proposal['addCandidates']], ['type: bug'])
        conflict = proposal['cardinalityConflicts'][0]
        self.assertEqual(conflict['namespace'], 'priority')
        self.assertEqual(conflict['existing'], [])
        self.assertEqual(conflict['withheldCandidates'], [
            {'name': 'priority: p0', 'evidenceLegacyLabels': ['P0']},
            {'name': 'priority: p1', 'evidenceLegacyLabels': ['p1']}])
        self.assertIn('single-value-namespace-conflict', proposal['investigationReasons'])

    def test_existing_priority_conflicts_with_legacy_and_is_preserved(self):
        proposal = plan(REGISTRY, DISPOSITIONS, [item(1, ['priority: p2', 'P0'])])['items'][0]
        self.assertEqual(proposal['addCandidates'], [])
        self.assertEqual(proposal['cardinalityConflicts'][0]['existing'], ['priority: p2'])
        self.assertEqual(proposal['remove'], [])

    def test_existing_conflicting_states_are_reported_without_additions(self):
        record = item(1, ['review: approved', 'review: required'])
        record['state'] = 'open'
        proposal = plan(REGISTRY, DISPOSITIONS, [record])['items'][0]
        self.assertEqual(proposal['cardinalityConflicts'][0]['namespace'], 'review')
        self.assertEqual(proposal['cardinalityConflicts'][0]['withheldCandidates'], [])

    def test_open_only_review_cardinality_does_not_apply_to_closed_item(self):
        proposal = plan(REGISTRY, DISPOSITIONS, [item(1, ['review: approved', 'review: required'])])['items'][0]
        self.assertEqual(proposal['cardinalityConflicts'], [])

    def test_existing_matching_priority_does_not_conflict(self):
        proposal = plan(REGISTRY, DISPOSITIONS, [item(1, ['priority: p0', 'P0'])])['items'][0]
        self.assertEqual(proposal['cardinalityConflicts'], [])

    def test_invalid_and_duplicate_items_rejected(self):
        with self.assertRaises(ValueError):
            plan(REGISTRY, DISPOSITIONS, [item(1, []), item(1, [])])
        with self.assertRaises(ValueError):
            plan(REGISTRY, DISPOSITIONS, [item(1, ['bug', 'BUG'])])
        with self.assertRaises(ValueError):
            plan(REGISTRY, DISPOSITIONS, [{'number': True, 'state': 'open', 'labels': []}])

    def test_proposal_digest_binds_inputs_and_report(self):
        first = plan(REGISTRY, DISPOSITIONS, [item(1, ['bug'])])
        same = plan(REGISTRY, DISPOSITIONS, [item(1, ['bug'])])
        changed = plan(REGISTRY, DISPOSITIONS, [item(1, ['bug', 'docs'])])
        self.assertEqual(first['proposalSha256'], same['proposalSha256'])
        self.assertNotEqual(first['proposalSha256'], changed['proposalSha256'])
        self.assertNotEqual(first['inputDigests']['itemsSha256'], changed['inputDigests']['itemsSha256'])
        expected = dict(first)
        digest = expected.pop('proposalSha256')
        self.assertEqual(digest, content_digest(expected))

    def test_digest_is_independent_of_object_key_order(self):
        self.assertEqual(content_digest({'a': 1, 'b': 2}), content_digest({'b': 2, 'a': 1}))

    def test_item_prestate_includes_identity_labels_and_timestamp(self):
        record = item(1, ['bug', 'docs'])
        record.update({'node_id': 'I_example', 'updated_at': '2026-12-23T12:00:00Z'})
        proposal = plan(REGISTRY, DISPOSITIONS, [record])['items'][0]
        self.assertTrue(proposal['preState']['evidenceComplete'])
        self.assertEqual(proposal['preState']['labels'], ['bug', 'docs'])
        self.assertEqual(proposal['preState']['nodeId'], 'I_example')

    def test_missing_prestate_evidence_requires_investigation(self):
        proposal = plan(REGISTRY, DISPOSITIONS, [item(1, ['bug'])])['items'][0]
        self.assertFalse(proposal['preState']['evidenceComplete'])
        self.assertIn('identity-or-timestamp-evidence-incomplete', proposal['investigationReasons'])


if __name__ == '__main__':
    unittest.main()
