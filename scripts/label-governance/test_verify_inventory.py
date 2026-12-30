import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location('verify_inventory', Path(__file__).with_name('verify-inventory.py'))
verify_inventory = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(verify_inventory)


class InventoryVerificationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)
        self.repo, self.repo_id = 'owner/repo', 123
        self.write_category('labels', [{'name': 'bug'}])
        self.write_category('issues', [{'number': 1}])

    def write_category(self, category, data):
        filename = f'{category}-00001.json'
        raw = json.dumps(data).encode()
        (self.directory / filename).write_bytes(raw)
        manifest = {'schemaVersion': 1, 'category': category, 'repository': self.repo,
                    'repositoryId': self.repo_id, 'complete': True, 'next': None,
                    'pages': [{'file': filename, 'url': f'https://api.github.com/repos/{self.repo}/{category}?per_page=100',
                               'count': len(data), 'sha256': hashlib.sha256(raw).hexdigest()}]}
        self.save_manifest(category, manifest)

    def save_manifest(self, category, manifest):
        (self.directory / f'{category}-manifest.json').write_text(json.dumps(manifest), encoding='utf-8')

    def check(self):
        return verify_inventory.verify(self.directory, self.repo, self.repo_id)

    def test_valid_capture(self):
        result = self.check()
        self.assertEqual((result['labels'], result['issuesAndPullRequests']), (1, 1))
        self.assertEqual(result['mode'], 'local-read-only')

    def test_changed_page_or_incomplete_manifest_fails(self):
        (self.directory / 'issues-00001.json').write_text('[]', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'digest mismatch'):
            self.check()
        self.write_category('issues', [{'number': 1}])
        path = self.directory / 'issues-manifest.json'
        manifest = json.loads(path.read_text(encoding='utf-8'))
        manifest['complete'] = False
        self.save_manifest('issues', manifest)
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            self.check()

    def test_rejects_duplicate_items_and_case_insensitive_labels(self):
        self.write_category('issues', [{'number': 1}, {'number': 1}])
        with self.assertRaisesRegex(ValueError, 'duplicate issue'):
            self.check()
        self.write_category('issues', [{'number': 1}])
        self.write_category('labels', [{'name': 'bug'}, {'name': 'BUG'}])
        with self.assertRaisesRegex(ValueError, 'duplicate label'):
            self.check()

    def test_rejects_foreign_identity_and_page_url(self):
        with self.assertRaisesRegex(ValueError, 'mismatched'):
            verify_inventory.verify(self.directory, self.repo, 456)
        path = self.directory / 'issues-manifest.json'
        manifest = json.loads(path.read_text(encoding='utf-8'))
        manifest['pages'][0]['url'] = 'https://example.com/repos/owner/repo/issues'
        self.save_manifest('issues', manifest)
        with self.assertRaisesRegex(ValueError, 'page URL'):
            self.check()


if __name__ == '__main__':
    unittest.main()
