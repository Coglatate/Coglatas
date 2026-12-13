# AQ Forms Main reconciliation

The UI/UX parent is cadd0aee0e351e90782453423c91ee023266e601. The synchronized Main parent is ce373e03143a2d8c5fa372bb6aff8d2ac9e089da.
The Git merge base is 4a89134ff18ba7475ee8429aa5b4a25ff8981d21. The trial reported 39 conflicting paths.

Workspace Survey publication from Main PR #2861 and the UI/UX port in #2891 share the same implementation lineage. Compare the exact Main publication squash 99c01cd1 with the port e46b0831 before reconciling later changes.

- The three canonical Workspace publication, public-entry and export migrations are byte-identical on both sides. The later UI/UX appearance, reception and branch migrations are additive. Preserve their latest model snapshot.
- Keep the branch version of the Forms editor and its tests. Main uses an earlier operator surface. Preserve the scoped Forms catalogue, dedicated editor, publication review, recovery, responses and history.
- Keep the branch version of the export runtime and hosted fixtures. It includes the separate runtime, explicit request creation modes, fingerprint revalidation, cancellation and request observations. UI/UX PR #2947 also carries Main deployment settings, the typed assertions from #2927, and expired-grant recovery and coverage from #2920.
- Keep the branch actor-aware browser evidence, newer Workspace routes, late-submission assertion and branching journey. Both the metadata route and Workspace form-detail route remain in the endpoint inventory.
- Integrate the Main operator instructions and link them to the existing expanded API contract.

## Conflicting paths

Each path below resolves to the UI/UX version after comparing the shared publication baseline and subsequent Main commits.

- frontend/src/app/features/aq/aq-workspace-draft-editor.ts
- frontend/src/app/features/aq/aq-workspace-publication.spec.ts
- frontend/src/app/features/aq/aq-workspace-publication.ts
- frontend/src/app/features/aq/aq-workspace-survey-export.spec.ts
- frontend/src/app/features/aq/aq-workspace-survey-export.ts
- frontend/src/app/features/aq/aq-workspace-surveys.ts
- src/Coglatas.Application/Forms/PublicSurveys/AqWorkspacePublicSurvey.cs
- src/Coglatas.Application/Forms/SurveyManagement/AqWorkspaceSurveyPublishing.cs
- src/Coglatas.Application/Forms/SurveyManagement/AqWorkspaceSurveyResultsService.cs
- src/Coglatas.Application/SurveyFeedback/Csv/FeedbackCsvContracts.cs
- src/Coglatas.Application/SurveyFeedback/Csv/FeedbackCsvService.Workspace.cs
- src/Coglatas.Application/SurveyFeedback/Csv/FeedbackCsvService.cs
- src/Coglatas.Application/SurveyFeedback/Csv/FeedbackExportWorkSource.cs
- src/Coglatas.Application/SurveyFeedback/SurveyFeedbackContracts.cs
- src/Coglatas.Domain/Entities/SurveySubmissionEntities.cs
- src/Coglatas.Domain/Entities/WorkspaceSurveyPublication.cs
- src/Coglatas.Infrastructure/Persistence/Configurations/WorkspaceSurveyPublicationConfiguration.cs
- src/Coglatas.Infrastructure/Persistence/EfAqPublicSurveyStore.cs
- src/Coglatas.Infrastructure/Persistence/Migrations/AppDbContextModelSnapshot.cs
- src/Coglatas.Infrastructure/Persistence/SurveyFeedback/EfSurveyFeedbackRepository.cs
- src/Coglatas.Web/Controllers/AqSurveyManagementController.cs
- src/Coglatas.Web/Controllers/FeedbackCsvController.Workspace.cs
- src/Coglatas.Web/Controllers/FeedbackCsvController.cs
- src/Coglatas.Web/SurveyFeedback/FeedbackExportRequestHosting.cs
- src/Coglatas.Web/SurveyFeedback/FeedbackExportSessionWorkRunner.cs
- src/Coglatas.Web/SurveyFeedback/FeedbackExportTestRuntime.cs
- src/Coglatas.Web/SurveyFeedback/WorkspaceSurveyExportRuntime.cs
- tests/Coglatas.Tests/Aq/AqManagementOpenApiTests.cs
- tests/Coglatas.Tests/Aq/AqOperatorHostedPostgreSqlTests.WorkspaceExportRestart.cs
- tests/Coglatas.Tests/Aq/AqOperatorHostedPostgreSqlTests.cs
- tests/Coglatas.Tests/Aq/FeedbackCsvLifecycleTests.cs
- tests/Coglatas.Tests/Aq/FeedbackExportRequestHostingTests.cs
- tests/Coglatas.Tests/Aq/WorkspaceSurveyPublicationPostgreSqlTests.cs
- tests/Coglatas.Tests/Aq/WorkspaceSurveyPublicationTests.cs
- tests/Coglatas.Tests/PostgreSql/ConversationAdmissionHostedHttpTests.cs
- tests/Coglatas.Tests/SecurityArchitecture/SecurityArchitectureApiInventoryTests.cs
- tests/aq-acceptance/basic-ci-evidence.mjs
- tests/aq-acceptance/basic-ci-evidence.node-test.mjs
- tests/aq-acceptance/workspace-survey.spec.ts

## Follow-up synchronization for Main browser qualification

Main advanced to `19e0b2b53cdb94748020262de73fe655af4c2705` with #2893 and #2958. The integration parent for this synchronization is `52c71d74f5679986620d395bb39f40e8fd4153cc`. Seven paths required resolution.

| Paths | Reconciliation |
| --- | --- |
| `aq-workspace-draft-editor.ts`, `aq-workspace-surveys.ts`, `aq-workspace-surveys.spec.ts` | Kept the direct editor route, publication review, and appearance controls. Integrated Main's form and version recovery checks and same-scope unsent creation behavior. Adapted coverage to the routed editor. |
| `basic-ci-evidence.mjs`, `basic-ci-evidence.node-test.mjs` | Kept the complete integration case inventory along with the allowlisted Main diagnostics, bounded HTTP status, and first-use case restrictions. |
| `workspace-survey.spec.ts` | Used the grant controls, Workspace membership readiness, and realtime reconnect checks from Main with the existing Forms routes and parameterized cases. |
| `survey-authoring.spec.ts` | Kept the inspector and direct Workspace editor, verified persisted revisions after an editor reset, moved Main's participant assign and remove checks to Presentation Details, and retained first-use realtime revocation and CSV checkpoints. |

The remaining cleanly merged paths carry Main's security fixture gating, bounded evidence, compose configuration, and documentation. The migrations and EF model snapshot are byte-identical to the integration parent.

## December 14, 2026 Main advance

Main advanced from 19e0b2b53cdb94748020262de73fe655af4c2705 to
a777bcedcfb8e5cf69a4c5c7c2dd17301f8a3b94 through PR #2969. The only path
changed is `.github/workflows/qodana-packet-verification.yml`, which updates
the configured .NET SDK from 11.0.100 to 11.0.101. The Forms candidate adopts
the canonical pin. The branch and prospective tree remain conflict-free and
the migration inventory is unchanged by this Main advance.

The next Main advance, 2e249d4021dc5bbf6c3d3a007ceb2492cb0bb554 through PR #2972,
updates AG Grid Angular and Community together from 36.3.0 to 37.0.0 and updates
their locked dependency metadata and Angular compatibility assertion. The
prospective source changes precisely those three frontend inputs. The isolated
locked install, compatibility tests, production build, and 207 focused Angular
checks passed on the prospective frontend tree.
