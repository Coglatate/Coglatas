import unittest
from unittest.mock import patch
from provision_minimum import fingerprint, REPOSITORY, REPOSITORY_ID
from select_issue_migration import select

REGISTRY = {'status': 'active'}
DISPOSITIONS = {'entries': [{'name': 'legacy', 'suggestedTargets': ['review: required'], 'condition': 'manual-investigation-required', 'disposition': 'investigate'}]}

def proposal():
    row = {'number': 1, 'kind': 'issue', 'state': 'open', 'preState': {'labels': ['legacy']}, 'investigationReasons': [], 'cardinalityConflicts': [], 'addCandidates': [{'name': 'review: required', 'evidenceLegacyLabels': ['legacy']}]}
    p = {'inputDigests': {'dispositionsSha256': fingerprint(DISPOSITIONS), 'registrySha256': fingerprint(REGISTRY)}, 'capture': {'repository': REPOSITORY, 'repositoryId': REPOSITORY_ID, 'issuesAndPullRequests': 1}, 'mode': 'proposal-only', 'executable': False, 'itemProposal': {'items': [row], 'itemsProcessed': 1}}
    return resign(p)

def resign(p):
    p['proposalSha256'] = fingerprint({k:v for k,v in p.items() if k != 'proposalSha256'})
    return p

@patch('select_issue_migration.policy')
class SelectionTests(unittest.TestCase):
    def test_investigation_cannot_be_cleared_by_forged_proposal(self, _):
        p = proposal()
        self.assertEqual(select(p, DISPOSITIONS, REGISTRY), [])
        p['itemProposal']['items'][0]['addCandidates'][0]['evidenceLegacyLabels'].append('legacy')
        self.assertEqual(select(resign(p), DISPOSITIONS, REGISTRY), [])

    def test_empty_selection_still_checks_capture_and_registry(self, _):
        for field, value in [('repositoryId', 0), ('issuesAndPullRequests', 2)]:
            p = proposal()
            p['capture'][field] = value
            with self.assertRaises(ValueError): select(resign(p), DISPOSITIONS, REGISTRY)
        p = proposal()
        p['inputDigests']['registrySha256'] = '0' * 64
        with self.assertRaises(ValueError): select(resign(p), DISPOSITIONS, REGISTRY)

    def test_duplicate_item_ids_rejected(self, _):
        p = proposal()
        p['itemProposal']['items'] *= 2
        p['itemProposal']['itemsProcessed'] = p['capture']['issuesAndPullRequests'] = 2
        with self.assertRaises(ValueError): select(resign(p), DISPOSITIONS, REGISTRY)
