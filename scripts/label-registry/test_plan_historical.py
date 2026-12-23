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


if __name__ == '__main__':
    unittest.main()
