import unittest
from copy import deepcopy
from select_issue_migration import select
from provision_minimum import fingerprint


DISPOSITIONS = {'entries': [{'name': 'legacy', 'suggestedTargets': ['review: required']}]}


def proposal():
    p = {'inputDigests': {'dispositionsSha256': fingerprint(DISPOSITIONS)}, 'mode': 'proposal-only', 'executable': False, 'itemProposal': {'items': [
        {'number': 1, 'kind': 'issue', 'state': 'open', 'preState': {'labels': ['legacy']},
         'investigationReasons': [], 'cardinalityConflicts': [],
         'addCandidates': [{'name': 'review: required', 'evidenceLegacyLabels': ['legacy']}]}]}}
    p['proposalSha256'] = fingerprint(p)
    return p


class SelectionTests(unittest.TestCase):
    def test_selects_only_evidenced_candidates(self):
        p = proposal()
        self.assertEqual(select(p, DISPOSITIONS), [{'number': 1, 'add': ['review: required']}])
        p['itemProposal']['items'][0]['addCandidates'][0]['evidenceLegacyLabels'] = ['missing']
        p['proposalSha256'] = fingerprint({k: v for k, v in p.items() if k != 'proposalSha256'})
        self.assertEqual(select(p, DISPOSITIONS), [])

    def test_unrelated_legacy_evidence_is_not_selected(self):
        p = proposal()
        p['itemProposal']['items'][0]['addCandidates'][0]['name'] = 'status: needs-triage'
        p['proposalSha256'] = fingerprint({k: v for k, v in p.items() if k != 'proposalSha256'})
        self.assertEqual(select(p, DISPOSITIONS), [])
        with self.assertRaises(ValueError):
            select(p, {'entries': []})
    def test_conflicts_and_tampering_are_rejected(self):
        p = proposal()
        p['itemProposal']['items'][0]['investigationReasons'] = ['uncertain']
        with self.assertRaises(ValueError):
            select(p, DISPOSITIONS)
        p['proposalSha256'] = fingerprint({k: v for k, v in p.items() if k != 'proposalSha256'})
        self.assertEqual(select(p, DISPOSITIONS), [])

if __name__ == '__main__':
    unittest.main()
