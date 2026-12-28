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
        self.assertEqual(set(labels), {'area: project-ide', 'area: forms', 'layer: backend', 'layer: frontend',
                                       'tech: angular', 'tech: dotnet', 'tech: typescript'})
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

    def test_dedicated_component_paths_are_independently_classified(self):
        expected = {
            'component: authorization': ['src/Coglatas.Application/Common/ScopeAuthorizationEvaluator.cs'],
            'component: reauthorization': [
                'src/Coglatas.Infrastructure/Persistence/CanonicalCurrentAuthorizationTargetResolver.cs'],
            'component: field-access-policy': [
                'src/Coglatas.Application/StudentRecords/StudentRecordAccessPolicy.cs'],
            'component: data-classification': [
                'src/Coglatas.Application/StudentRecords/StudentRecordDataPolicy.cs'],
            'component: participants': ['frontend/src/app/features/aq/aq-event-participants.html'],
            'component: read-receipts': [
                'frontend/src/app/features/messaging/conversation-read-action/conversation-read-action.component.ts'],
        }
        paths = [path for matches in expected.values() for path in matches]
        result = classify(paths, True, HUMAN, RULES)
        components = {item['name']: item['evidencePaths'] for item in result['candidates']
                      if item['name'].startswith('component: ')}
        self.assertEqual(components, expected)

    def test_shared_files_and_similarly_named_paths_do_not_imply_components(self):
        paths = ['src/Coglatas.Web/Program.cs', 'src/Coglatas.Application/Forms/SurveyManagement/AqEventCapacityHealth.cs',
                 'src/Coglatas.Application/StudentRecords/StudentRecordService.cs',
                 'src/Coglatas.Application/Security/Redaction/IRedactionService.cs',
                 'frontend/src/app/features/messaging/messaging.facade.ts',
                 'frontend/src/app/features/aq/aq-api.ts', 'docs/examples/StudentRecordDataPolicy.cs']
        result = classify(paths, True, HUMAN, RULES)
        self.assertFalse(any(entry['name'].startswith('component: ') for entry in result['candidates']))

    def test_ci_categories_and_test_categories_require_separate_dedicated_evidence(self):
        paths = ['.github/workflows/setup-main-merge-queue.yml', 'scripts/ci/configure-persistent-caches.sh',
                 'scripts/ci/install-self-hosted-runner-pool.sh', 'scripts/ci/restore-main-build-artifacts.sh',
                 'tests/ui/audit-accessibility.spec.ts', 'tests/ui/angular-smoke.spec.ts',
                 'tests/ui/mobile-compatibility.spec.ts', '.github/workflows/mobile-compatibility.yml',
                 'src/Coglatas.Application/Artifacts/ArtifactService.cs']
        labels = {item['name']: item['evidencePaths'] for item in classify(paths, True, HUMAN, RULES)['candidates']}
        self.assertEqual(labels['ci: merge-queue'], paths[:1])
        self.assertEqual(labels['ci: cache'], paths[1:2])
        self.assertEqual(labels['ci: runner'], paths[2:3])
        self.assertEqual(labels['ci: artifact'], paths[3:4])
        self.assertEqual(labels['test: accessibility'], paths[4:5])
        self.assertEqual(labels['test: smoke'], paths[5:6])
        self.assertEqual(labels['test: compatibility'], paths[6:7])
        self.assertNotIn('type: test', labels)
        self.assertNotIn('ci', labels)

    def test_product_areas_report_only_the_matching_module_paths(self):
        expected = {
            'area: administration': ['frontend/src/app/features/admin/audit-log-page/audit-log-page.component.ts'],
            'area: files': ['src/Coglatas.Application/Files/FileActivityService.cs',
                            'frontend/src/app/features/files/file-preview.service.ts'],
            'area: iam': ['src/Coglatas.Application/Auth/AuthService.cs'],
            'area: integration': ['src/Coglatas.Application/Integrations/IntegrationService.cs'],
            'area: conversation': ['src/Coglatas.Application/Messaging/ConversationService.cs'],
            'area: notification': ['src/Coglatas.Application/Notifications/AqReceptionNotice.cs'],
            'area: project': ['frontend/src/app/features/projects/projects-overview-page/projects-overview-page.component.ts'],
            'area: task': ['frontend/src/app/features/projects/my-tasks-page/my-tasks-page.component.ts'],
            'area: search': ['src/Coglatas.Application/Search/SearchDtos.cs'],
            'area: tenant': ['src/Coglatas.Application/Tenancy/TenantService.cs'],
            'area: workspace': ['frontend/src/app/features/workspaces/member-management.facade.ts'],
        }
        paths = [path for matches in expected.values() for path in matches]
        paths.extend(['src/Coglatas.Application/TenantExports/TenantExportService.cs',
                      'frontend/src/app/features/projects/project-related-shared.ts'])
        result = classify(paths, True, HUMAN, RULES)
        areas = {item['name']: item['evidencePaths'] for item in result['candidates']
                 if item['name'].startswith('area: ')}
        self.assertEqual(areas, {name: sorted(matches) for name, matches in expected.items()})

    def test_forms_area_combines_with_frontend_backend_and_technology(self):
        frontend = 'frontend/src/app/features/aq/aq-api.ts'
        controller = 'src/Coglatas.Web/Controllers/AqSurveyManagementController.cs'
        adjacent = 'src/Coglatas.Web/Controllers/AqUnrelatedController.cs'
        result = classify([frontend, controller, adjacent], True, HUMAN, RULES)
        labels = {entry['name']: entry['evidencePaths'] for entry in result['candidates']}
        self.assertEqual(labels['area: forms'], [frontend, controller])
        self.assertEqual(labels['layer: frontend'], [frontend])
        self.assertEqual(labels['tech: typescript'], [frontend])
        self.assertEqual(labels['tech: angular'], [frontend])
        self.assertEqual(labels['layer: api'], [controller, adjacent])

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

    def test_test_only_work_type_requires_complete_dedicated_test_evidence(self):
        paths = ['frontend/src/app/app.routes.spec.ts', 'tests/ui/real-backend-smoke.spec.ts',
                 'tests/visual/forms-editor.spec.ts']
        result = classify(paths, True, HUMAN, RULES)
        labels = {entry['name']: entry['evidencePaths'] for entry in result['candidates']}
        self.assertEqual(labels['type: test'], sorted(paths))
        self.assertEqual(labels['test: unit'], paths[:1])
        self.assertEqual(labels['test: e2e'], paths[1:2])
        self.assertEqual(labels['test: visual'], paths[2:])
        for changed, complete in ((paths, False), (paths + ['frontend/src/app/app.routes.ts'], True),
                                  (paths + ['tests/ui/penpot-responsive.spec.ts'], True)):
            with self.subTest(changed=changed, complete=complete):
                self.assertNotIn('type: test', {entry['name'] for entry in
                                                classify(changed, complete, HUMAN, RULES)['candidates']})

    def test_mocked_ui_does_not_imply_real_backend_end_to_end_evidence(self):
        mocked = 'tests/ui/penpot-responsive.spec.ts'
        journey = 'tests/ui/real-backend-smoke.spec.ts'
        labels = {entry['name']: entry['evidencePaths'] for entry in
                  classify([mocked, journey], True, HUMAN, RULES)['candidates']}
        self.assertEqual(labels['test: e2e'], [journey])

    def test_technology_uses_exact_files_and_suffixes_without_hosted_bundle_evidence(self):
        paths = ['Dockerfile', 'infra/docker/frontend-dev.Dockerfile', 'infra/compose/dev/db.yml',
                 'frontend/angular.json', 'tests/ui/actor-replacement-real.mjs',
                 'src/Coglatas.Web/wwwroot/browser/main.js', 'subdir/Dockerfile', 'notes.ts.md',
                 'frontend/package-lock.json']
        labels = {entry['name']: entry['evidencePaths'] for entry in classify(paths, True, HUMAN, RULES)['candidates']}
        tech = {name: evidence for name, evidence in labels.items() if name.startswith('tech: ')}
        self.assertEqual(tech, {'tech: angular': [paths[3]], 'tech: docker': sorted(paths[:2]),
                                'tech: docker-compose': [paths[2]], 'tech: javascript': sorted(paths[4:5] + paths[-1:])})

    def test_technical_families_preserve_independent_evidence(self):
        paths = [
            'src/Coglatas.Web/Controllers/TenantExportController.cs',
            'src/Coglatas.Infrastructure/Persistence/Migrations/Example.cs',
            '.github/workflows/setup-main-merge-queue.yml',
            'tests/ui/audit-accessibility.spec.ts',
            'tests/functional/auth/fci03-architecture-contract.spec.ts',
            'tests/Coglatas.Tests/Aq/FeedbackExportHostedStorageRecoveryPostgreSqlTests.cs',
            'src/Coglatas.Application/SurveyFeedback/SurveyFeedbackComparisonProjection.cs',
            'tests/ui/unrelated-accessibility.spec.ts',
        ]
        result = classify(paths, True, HUMAN, RULES)
        found = {item['name']: item['evidencePaths'] for item in result['candidates']}
        for name, expected in {
            'component: export': paths[0:1],
            'architecture: migration': paths[1:2],
            'ci: merge-queue': paths[2:3],
            'test: accessibility': paths[3:4],
            'test: contract': paths[4:5],
            'test: recovery': paths[5:6],
            'area: forms': paths[6:7],
        }.items():
            with self.subTest(name=name):
                self.assertEqual(found[name], expected)
        self.assertNotIn('severity: critical', found)
        self.assertNotIn('type: security-fix', found)

    def test_path_rule_typo_or_ambiguous_selectors_are_rejected(self):
        for selector in ({'path': 'Dockerfile', 'prefix': 'infra/'}, {'suffixes': []},
                         {'prefix': 'infra/', 'suffix': '.yaml'}, {'suffixes': ['.md/x']}):
            with self.subTest(selector=selector), self.assertRaises(ValueError):
                classify(['Dockerfile'], True, HUMAN,
                         {'schemaVersion': 1, 'rules': [{**selector, 'labels': ['tech: docker']}]})

    def test_ci_path_and_verified_bot_provenance(self):
        result = classify(['.github/workflows/ci.yml'], True,
                          {'metadata_verified': True, 'type': 'Bot', 'login': 'dependabot[bot]'}, RULES)
        self.assertEqual({x['name'] for x in result['candidates']}, {'ci: pipeline', 'tech: github-actions'})
        self.assertEqual(result['provenanceCandidates'], ['automation: dependabot'])
        for author in ({'metadata_verified': False, 'type': 'Bot', 'login': 'dependabot[bot]'},
                       {'metadata_verified': True, 'type': 'User', 'login': 'dependabot[bot]'}):
            self.assertEqual(classify([], True, author, RULES)['provenanceCandidates'], [])

    def test_dependency_work_type_needs_complete_manifest_only_bot_evidence(self):
        bot = {'metadata_verified': True, 'type': 'Bot', 'login': 'dependabot[bot]'}
        manifests = ['frontend/package.json', 'frontend/package-lock.json']
        for paths, complete, author, expected in (
            (manifests, True, bot, True),
            (manifests, False, bot, False),
            (manifests, True, HUMAN, False),
            (manifests + ['frontend/src/app/app.routes.ts'], True, bot, False),
            (['src/Coglatas.Web/wwwroot/package.json'], True, bot, False),
        ):
            with self.subTest(paths=paths, complete=complete, author=author):
                result = classify(paths, complete, author, RULES)
                labels = {item['name'] for item in result['candidates']}
                self.assertEqual('type: dependency' in labels, expected)

    def test_infrastructure_work_type_requires_a_complete_dedicated_diff(self):
        deployment = ['Dockerfile', 'infra/compose/dev/db.yml']
        for paths, complete, expected in (
            (deployment, True, True),
            (deployment, False, False),
            (deployment + ['src/Coglatas.Infrastructure/Persistence/AppDbContext.cs'], True, False),
            (['infra/config-explanation.md'], True, False),
        ):
            with self.subTest(paths=paths, complete=complete):
                result = classify(paths, complete, HUMAN, RULES)
                labels = {item['name'] for item in result['candidates']}
                self.assertEqual('type: infrastructure' in labels, expected)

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
