# Independent Phase III-A review

**CONDITIONAL_PASS for advisory analysis.** No in-scope P0 observed. The P1 findings below were corrected in the reviewed sources. Production adoption, through-commit behavior, catalog completeness and deployment remain unqualified. Use the execution ledger for test runs and exact integrated revisions.

## Independent checks

I inspected the C# Roslyn and EF exporters, ownership and projection policies, data and contract generators, negative fixtures and raw combined replay **72c470035ae706e1e618b323934888c3e3af0878**. Five reconstructed assemblies covered 828 sources without reported compiler errors. The observations contain 41,277 sites, 732 unresolved entries and 19 resolved omissions after excluding package requests. The four unregistered admission writes match declarations in WorkspaceAdmission.cs. WorkspaceAdmissionPersistenceModel explicitly keeps them outside the production model. The other 15 represent projects or assemblies.

I recomputed directed reachability independently of the analyzer by initializing an adjacency set for each owner and unioning through each intermediate owner. Mutual reachability on resolved cross-owner observations gave the following.

| Observation | Cyclic component |
| --- | --- |
| Combined original | All 31 |
| EF constraints | Auth, Files, Group, Notification, Planning, Project, Task, Tenant, Workspace |
| 45 non-seed cross-owner staging sites | Audit, IAM, Persistence, Project, Task |
| 32 remaining under the narrower stewardship proposal | Project, Task |

The last sensitivity applies the Group and Channel class boundaries in OrganizationRepositories.cs at lines 72 and 143, the ResearchPlan adapter and the two proposed steward changes below. It changes no command, permission, table or transaction. The 146 total cross-owner staging sites and 124 unique diagnostics answer different questions. The two Forms audit actions in EfAqPublicSurveyStore.cs at lines 212 and 523 illustrate why deduplication cannot define coverage.

## Findings and disposition

| Severity | Evidence | Disposition |
| --- | --- | --- |
| P1 | The first relocation map gave SystemSetting and ExportPackageGrant their observed Persistence and Tenant owners while the data proposal assigned IAM and Student. The graph sensitivity also omitted the eight mixed Group and Channel writes. | Corrected. Rechecked original model provenance, IAM and Student proposals, and the 32-site sensitivity. Ownership approval remains open. |
| P1 | The first map placed three Domain bases under a persistence contract and described Persistence as the consumer of IUnitOfWork. Its 20 observed consuming owners did not include Persistence. | Corrected. Rechecked DEFER and unchanged source locations for Entity, AuditableEntity, SoftDeletableEntity, ITenantEntity and IUnitOfWork. Preserve reference direction. |
| P1 | The original event-only filter covered 92 publisher or Outbox signals and missed consumer evidence such as messaging.facade.ts line 2163. The runtime view omitted constructor injection candidates. Mixed Host cycles received a composition label. | Corrected in qualify.mjs, projections.mjs and phase3.test.mjs. Event catalog references and provider sites remain inferred. G07 includes injection candidates. The mixed Host fixture remains unresolved with a separate implementation cycle. |
| P2 | Some service requests use external option types or non-generic typeof lookups. The assembly providing a lookup method can differ from the assembly declaring the requested token. | Keep provider choice unresolved without a binding. Review ApiEnvelope.cs line 51 and SecurityOpenApiOperationTransformer.cs line 240 before claiming exhaustive token coverage. |
| P2 | Catalog and file references can include declarations, indirect reachability and test-name hits. Projects.TaskWorkflowChanged.v1 has no producer in the reviewed literal or alias sites. | Preserve the hold. Require producer evidence, payload compatibility and old-reader tests before migration. |

## Catalog and transaction checks

The 147-mapping EF inventory has 306 FKs including 175 cross-owner relationships, 137 Restrict and 38 SetNull among those crossings. The disposable PostgreSQL 18.7 catalog after 122 migrations has 318 FKs including **five cascades**. Comparing ordered table and key names and delete actions independently gave 297 common signatures, nine model-only and 21 catalog-only. This comparison excludes nullability and indexes. The separate EF physical-column comparison governs those columns.

All migration references below are under src/Coglatas.Infrastructure/Persistence/Migrations. Preserve additional database constraints during any stewardship review.

| Catalog-only keys | Evidence and review |
| --- | --- |
| 6 | 20260819070000_Wpc02DTaskWorkflowTemplates.cs defines template and default relationships. Review Task lifecycle with Tenant and Workspace. |
| 6 | 20260830150000_AddTaskExecutionMaterializedSources.cs lines 51–63 and 20260830220000_AddTaskExecutionResults.cs lines 44–74 bind execution to sources, results and Files. Keep source and result provenance. |
| 2 | 20260901150000_AddFileVersionsActivityProjection.cs lines 34–37 links versions to file objects and creators. |
| 2 | 20260903123000_AddAnnouncementEngagementSidecar.cs line 32 and 20260924133000_AddCoglatasUiCanonicalChangeJournal.cs line 77 supply the additional cascades. Test parent deletion and rollback with Announcement and the journal coordinator. |
| 2 | 20261124084252_AddSurveyPresentationFoundation.cs lines 1117–1123 adds composite event/project and submission/target integrity. Preserve tenant key order. |
| 3 | OrdinaryFormsCutoverSql.cs lines 244–246 and 285–330 bind questions to canonical Forms and retain two pre-AQ relationships. The same cutover explains the nine legacy model-only signatures through replacement views and key changes. |

The research_plans to research_plan_revisions key is DEFERRABLE INITIALLY DEFERRED in both the catalog and 20260830090106_AddResearchPlanCurrentRevisionConstraint.cs. Keep the same-plan reference valid at commit. A clean model snapshot check cannot substitute for catalog comparison.

StudentRecordService.cs lines 134–139 save the restricted grant before staging the allow audit. Confirm durable audit and rollback through request disposal before changing the coordinator. Preserve the Phase III-B hold on Project activation versus revocation and membership removal. Existing creation evidence cannot establish activation behavior. No owner permission follows from a static write category.

This review used source, replay records, relocation output, catalog evidence and fixture inspection. It did not run a second build, replay production requests or approve physical separation.

## Integrated evidence recheck

I repeated the graph review on the enriched inputs at **73ad4feaa8b61829872c8c70c9fc561f5d603293** and the final token-aware output. For every G01–G18 view I checked each canonical ID for exactly one inclusion or documented exclusion, compared cross-owner counts and cyclic components with independent transitive closure, and followed every witness ID, source location and directed hop back to the canonical graph. All 18 agreed. G03 retained a 17-owner component. G10 includes possible mutations and SQL and retains eight owners in its cycle. G11 retained nine. G13 contains 209 static signals including 117 provider and consumer references added to the original 92 calls.

The P2 lookup issue above is resolved for the reviewed static requests. The 21 known framework generic requests and the two reviewed typeof calls resolve to 22 external references and one IAM declaration. Dynamic provider selection remains unknown. The 732 rows divide into 339 newly attributed static edges, 301 invalid invocation observations and 92 retained unknowns. The latter cover 77 SQL targets, 13 reflective operations and two generic writes.

I verified 175 distinct classified keys, 45 distinct matching write identities, 124 unique diagnostic fingerprints matching the replay and no inferred writer approvals. The enriched physical-column and nullability comparison confirmed 297 matching relationships, nine model-only, 21 catalog-only and zero mismatches among the common keys. Neither the remaining database differences nor the audit and event evidence gaps are clearance for extraction.
