import json
import unittest
from pathlib import Path

from classify import classify

RULES = json.loads(Path(__file__).with_name('rules.json').read_text())
HUMAN = {'metadata_verified': True, 'type': 'User', 'login': 'contributor'}


class ClassificationTests(unittest.TestCase):
    def test_multiple_areas_and_layers_have_path_evidence(self):
        paths = ['src/Coglatas.Application/ProjectIde/A.cs', 'src/Coglatas.Application/Forms/B.cs',
                 'frontend/src/app/app.ts']
        result = classify(paths, True, HUMAN, RULES)
        labels = {entry['name']: entry['evidencePaths'] for entry in result['candidates']}
        self.assertEqual(set(labels), {'area: project-ide', 'area: forms', 'layer: backend', 'layer: frontend'})
        self.assertEqual(labels['area: forms'], [paths[1]])
        self.assertFalse(result['needsInvestigation'])
        self.assertFalse(result['executable'])

    def test_realtime_component_uses_specific_path_evidence(self):
        paths = ['src/Coglatas.Application/Realtime/RealtimeContracts.cs',
                 'src/Coglatas.Web/Realtime/AppHub.cs', 'src/Coglatas.Web/Controllers/FilesController.cs']
        result = classify(paths, True, HUMAN, RULES)
        labels = {entry['name']: entry['evidencePaths'] for entry in result['candidates']}
        self.assertEqual(labels['component: realtime'], paths[:2])
        self.assertNotIn('component: realtime', {entry['name'] for entry in
                         classify([paths[2]], True, HUMAN, RULES)['candidates']})

    def test_export_component_requires_tenant_export_directory_evidence(self):
        export = 'src/Coglatas.Application/TenantExports/TenantExportService.cs'
        adjacent = 'src/Coglatas.Application/Tenancy/TenantAuthorizationService.cs'
        result = classify([export, adjacent], True, HUMAN, RULES)
        labels = {entry['name']: entry['evidencePaths'] for entry in result['candidates']}
        self.assertEqual(labels['component: export'], [export])
        self.assertNotIn('component: export', {entry['name'] for entry in
                         classify([adjacent], True, HUMAN, RULES)['candidates']})

    def test_mixed_changes_do_not_get_documentation_only_type(self):
        result = classify(['docs/guide.md', 'frontend/src/app/a.ts'], True, HUMAN, RULES)
        self.assertNotIn('type: documentation', [x['name'] for x in result['candidates']])
        self.assertTrue(result['needsInvestigation'])
        result = classify(['docs/guide.md', 'README.md'], True, HUMAN, RULES)
        self.assertEqual([x['name'] for x in result['candidates']], ['type: documentation'])

    def test_partial_paths_never_imply_documentation_only(self):
        result = classify(['docs/guide.md'], False, HUMAN, RULES)
        self.assertEqual(result['candidates'], [])
        self.assertTrue(result['needsInvestigation'])

    def test_ci_path_and_verified_bot_provenance(self):
        result = classify(['.github/workflows/ci.yml'], True,
                          {'metadata_verified': True, 'type': 'Bot', 'login': 'dependabot[bot]'}, RULES)
        self.assertEqual({x['name'] for x in result['candidates']}, {'ci: pipeline', 'tech: github-actions'})
        self.assertEqual(result['provenanceCandidates'], ['automation: dependabot'])
        for author in ({'metadata_verified': False, 'type': 'Bot', 'login': 'dependabot[bot]'},
                       {'metadata_verified': True, 'type': 'User', 'login': 'dependabot[bot]'}):
            self.assertEqual(classify([], True, author, RULES)['provenanceCandidates'], [])

    def test_invalid_or_ambiguous_inputs_are_not_treated_as_classified(self):
        for path in ('../outside', '/absolute', 'frontend/../test', 'front\\app', 'x\ny'):
            with self.subTest(path=path), self.assertRaises(ValueError):
                classify([path], True, HUMAN, RULES)
        with self.assertRaises(ValueError):
            classify(['docs/a.md', 'docs/a.md'], True, HUMAN, RULES)
        self.assertTrue(classify(['unmapped/file.xyz'], True, HUMAN, RULES)['needsInvestigation'])
        self.assertTrue(classify([], True, HUMAN, RULES)['needsInvestigation'])


if __name__ == '__main__':
    unittest.main()
