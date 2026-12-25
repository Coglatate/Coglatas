import unittest
from copy import deepcopy
from select_issue_migration import select
from provision_minimum import fingerprint


def proposal():
    p = {'mode': 'proposal-only', 'executable': False, 'itemProposal': {'items': [
        {'number': 1, 'kind': 'issue', 'state': 'open', 'preState': {'labels': ['legacy']},
         'investigationReasons': [], 'cardinalityConflicts': [],
         'addCandidates': [{'name': 'review: required', 'evidenceLegacyLabels': ['legacy']}]}]}}
    p['proposalSha256'] = fingerprint(p)
    return p


class SelectionTests(unittest.TestCase):
    def test_selects_only_evidenced_candidates(self):
        p = proposal()
        self.assertEqual(select(p), [{'number': 1, 'add': ['review: required']}])
        p['itemProposal']['items'][0]['addCandidates'][0]['evidenceLegacyLabels'] = ['missing']
        p['proposalSha256'] = fingerprint({k: v for k, v in p.items() if k != 'proposalSha256'})
        self.assertEqual(select(p), [])
    def test_conflicts_and_tampering_are_rejected(self):
        p = proposal()
        p['itemProposal']['items'][0]['investigationReasons'] = ['uncertain']
        with self.assertRaises(ValueError):
            select(p)
        p['proposalSha256'] = fingerprint({k: v for k, v in p.items() if k != 'proposalSha256'})
        self.assertEqual(select(p), [])

if __name__ == '__main__':
    unittest.main()
