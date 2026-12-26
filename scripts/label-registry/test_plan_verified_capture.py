import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from plan_historical import content_digest
from plan_verified_capture import VERIFY, make_proposal
from validate import LABEL_DIR, read_json

REGISTRY = read_json(LABEL_DIR / 'registry.json')
DISPOSITIONS = read_json(LABEL_DIR / 'legacy-dispositions.json')


class VerifiedCaptureProposalTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.labels = [{'name': 'bug', 'color': 'd73a4a', 'description': 'Defect'}]
        self.items = [{'number': 1, 'state': 'open', 'labels': [{'name': 'bug'}]}]
        self.write_category('labels', self.labels)
        self.write_category('issues', self.items)

    def write_category(self, category, data):
        name = f'{category}-00001.json'
        raw = json.dumps(data).encode('utf-8')
        (self.directory / name).write_bytes(raw)
        manifest = {'schemaVersion': 1, 'repository': 'owner/repo', 'repositoryId': 123,
                    'category': category, 'complete': True, 'next': None,
                    'pages': [{'file': name, 'url': f'https://api.github.com/repos/owner/repo/{category}?per_page=100',
                               'count': len(data), 'sha256': hashlib.sha256(raw).hexdigest()}]}
        (self.directory / f'{category}-manifest.json').write_text(json.dumps(manifest), encoding='utf-8')

    def proposal(self):
        summary, records = VERIFY.read_verified(self.directory, 'owner/repo', 123)
        return make_proposal(summary, records, REGISTRY, DISPOSITIONS)

    def test_uses_verified_pages_and_is_non_executable(self):
        # An altered assembled file is not an input to the proposal.
        (self.directory / 'issues.json').write_text('[]', encoding='utf-8')
        result = self.proposal()
        self.assertFalse(result['executable'])
        self.assertEqual(result['itemProposal']['itemsProcessed'], 1)
        self.assertEqual(result['itemProposal']['items'][0]['addCandidates'][0]['name'], 'type: bug')
        self.assertEqual(result['inputDigests']['itemsSha256'], content_digest(self.items))
        self.assertEqual(result['registryProposal']['delete'], [])
        self.assertEqual(result, self.proposal())
        body = dict(result)
        fingerprint = body.pop('proposalSha256')
        self.assertEqual(fingerprint, content_digest(body))

    def test_tampered_page_fails_before_planning(self):
        (self.directory / 'issues-00001.json').write_text('[]', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'digest mismatch'):
            self.proposal()

    def test_inconsistent_label_snapshot_fails_closed(self):
        self.write_category('issues', [{'number': 1, 'state': 'open', 'labels': [{'name': 'missing'}]}])
        with self.assertRaisesRegex(ValueError, 'do not match'):
            self.proposal()

    def test_wrong_repository_identity_fails(self):
        with self.assertRaisesRegex(ValueError, 'mismatched'):
            VERIFY.read_verified(self.directory, 'owner/repo', 124)

    def test_retained_baseline_excludes_issue_bodies_and_other_unused_fields(self):
        self.items[0]['body'] = 'private test content'
        self.items[0]['title'] = 'private title'
        self.items[0]['labels'][0]['url'] = 'unneeded label URL'
        self.write_category('issues', self.items)
        result = self.proposal()
        self.assertNotIn('private test content', json.dumps(result))
        self.assertNotIn('private title', json.dumps(result))
        self.assertNotIn('unneeded label URL', json.dumps(result))
        self.assertEqual(result['projectedBaseline']['issues'][0]['labels'], [{'name': 'bug'}])


if __name__ == '__main__':
    unittest.main()
