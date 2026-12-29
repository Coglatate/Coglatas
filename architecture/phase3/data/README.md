# Persistence ownership review for #3904

**Proposed, advisory.** One database and one shared migration sequence remain in place. The model evidence covers the AppDbContext exported by #3915. It does not enumerate every table used by SQL or an optional context. Authorization and execution through commit need separate evidence.

## Reproduce

Run from the repository root in the integrated checkout with #3915, its additional EF metadata, and #3916. Use the [observer instructions](../../README.md) through the check step with a fresh directory. Then run the following.

~~~powershell
node --test tests/architecture/data.test.mjs
node tools/architecture/phase3/data.mjs ../enriched ../classified
node tools/architecture/phase3/data.mjs ../enriched ../with-catalog ../catalog.json
~~~

The last command is optional and consumes an independently exported JSON array for a disposable migrated PostgreSQL schema. Each row has table, ordered columns, principal, ordered principalKey, nullable (ordered booleans) and deleteBehavior (Restrict, SetNull, Cascade or NoAction). Compare a single schema. Align the database, migration and code revisions first. A missing export yields NOT_RUN. DRIFT_REVIEW retains unmatched model relationships, database-only relationships and mismatched nullability or delete actions. Match scope excludes defaults, unique indexes, SQL functions, triggers, deferrability, RLS and production state. Review any drift independently of the command exit code.

Use data-summary.json for measures and sensitivity, persistence-reconciliation.json for all staging IDs, exclusions, FK IDs and registered migration sources, foreign-key-classification.json for crossing relationships, cross-owner-write-classification.json for command evidence and persistent-resource-ownership.json for the proposed table map. Use source paths at the recorded revision. The original source and target module IDs are retained. No production allowlist is generated. Null permission lists indicate unknown approvals.

The reference evidence is the [#3899 replay](https://github.com/Coglatate/Coglatas/issues/3899) at 11107b849 with observer 7fd3ea3d2 and graph SHA-256 d8d0fa8282acaeecf71b2d0814100a729dbb022041734e9a4fe1e30cb7487c84. The script compares sorted identity digests of the original CLR relationships, mappings, registered migrations and cross-owner staging sites. It checks recorded declaration paths, owners and method names. This intentionally rejects source or ownership drift even with equal totals. Reconcile changed rows individually before repinning. Added physical fields are compared separately. No historical nullability or uniqueness can be reconstructed from the old export alone.

## Foreign keys

The reference contains 147 mappings, 122 registered migrations and 306 FKs. For the 175 crossing proposed owners the role counts are mutually exclusive.

| Primary role | Count | Preservation obligation |
| --- | ---: | --- |
| Identity reference | 66 | Preserve identity lifecycle, review suspension and retention separately |
| Business referential integrity | 38 | Keep parent and referencing commands coordinated |
| Tenant isolation | 29 | Maintain tenant equality components and order |
| Cross-context reference | 24 | Retain surviving rows and review access after detachment |
| Membership integrity | 8 | Recheck active membership at the decision point |
| Audit reference | 5 | Preserve history across actor and parent deletion |
| Historical reference | 5 | Retain referenced evidence or revision |

There are 74 references to users, including membership and audit. 32 crossing keys carry TenantId, including two membership references and the execution snapshot reference classified under history. A populated composite key can enforce alignment. An omitted nullable component may leave the row outside that check. The other 143 FKs do not themselves ensure tenant equality. Scope may instead depend on a parent path or global identity. Of 147 mappings, 138 have a TenantId and 138 have a query filter. Neither fact grants access.

Keep all 137 Restrict and 38 SetNull relationships across owners. KEEP covers 58 restricted identity references. KEEP_WITH_EXPLICIT_CONTRACT covers the remaining 117, including all detachment paths. Require denial after loss of the only authorized parent. A surviving file, audience or audit record must retain its intended visibility. Preserve the three model cascades within owners, including File selection items, security evaluation results and survey feedback export grants. The last two bind additional scope columns. Test rollback and orphan rejection for each. Related suites identify starting points for review. They do not establish direct constraint coverage. Operation locations are static staging sites on either participating table.

Check these examples under src/Coglatas.Infrastructure/Persistence.

- Configurations/SecurityEvaluationConfigurations.cs lines 38–39 and 66–67 and migration 20261009000906 lines 52–87 preserve the Project and tenant binding before cascading rule results.
- Configurations/ResearchPlanConfigurations.cs lines 33–48 bind the Task and Project together. The internal plan-to-current-revision key uses NoAction. Migration 20260830090106 line 32 defers this check until commit. A test ending after SaveChanges in an open transaction can miss rejection.
- Migration 20260830103107 line 46 binds a Task execution snapshot to the exact revision, tenant, workspace, Project, Task and revision number. Deleting this reference could leave execution provenance unverifiable.
- Migration 20260831114644 lines 48–53 cascades snapshot item deletion. Check inherited scope for items without TenantId.

## Staging and governance

146 cross-owner staging locations include 101 in files ending in Seed.cs. The remaining 45 locations reach 31 distinct tables. ARCH-005 has 124 distinct fingerprints overall and 44 for the non-seed group. It keys on rule, owner pair, type, path and symbol. EfAqPublicSurveyStore.cs lines 212 and 523 stage different audit actions under one fingerprint. A bulk AddRange or repeated request may represent many row changes. One location can also be unreachable at runtime.

| Classification | Sites | Interpretation |
| --- | ---: | --- |
| Incorrect owner assignment | 12 | Group and Channel adapters in a mixed file, Planning adapter and global settings |
| Legacy cross-module write | 16 | Fourteen Task operations on IProjectRepository and two compatibility workflow sites |
| Valid transaction coordination | 10 | Scoped multi-resource staging, subject to command and authority checks |
| Valid audit write | 5 | Two receipt actions, security event, frozen cohort marker and digest restart |
| Valid infrastructure write | 1 | New Project execution scope default |
| Unresolved | 1 | Student restricted export grant and audit ordering |

“Valid” describes the intended architectural role under the stated contract. No authorization approval is inferred. There is no positive evidence here of an unauthorized write. Every decision remains unapproved. The unresolved grant would still require review under a different table owner.

Four resolved writes outside the table map use WorkspaceAdmissionLink and WorkspaceAdmissionRequest in generic admission contexts. MembershipAdmission/WorkspaceAdmissionPersistenceModel.cs lines 16, 49 and 78 defines separate mappings. Two generic T writes in AqSurveyManagementRepository.cs lines 477 and 483 remain unresolved. None is counted as an AppDbContext cross-owner write. Raw SQL, intercepted writes, scalar modifications, database triggers, dynamic dispatch and unobserved paths need complementary tracing. The caller list matches interface names on static call records. Same-file calls can disappear from this projection. Explicit operation traces cover those cases.

## Write cycle and ownership sensitivity

The five-member staging SCC includes the following path in Infrastructure.

1. Audit/DbAuditLogger.cs line 150 stages IAM security history.
2. Persistence/AdminRepository.cs line 131 stages a system setting attributed to Persistence.
3. Persistence/AppDbContext.cs line 511 initializes a Project execution scope.
4. Persistence/ProjectActivationWorkflowStore.cs line 33 stages a Task workflow definition.
5. Persistence/TaskDeadlineDigestRepository.cs line 1088 stages Audit history.

AppDbContext.cs lines 665 and 680 also reach Task directly. TaskExecutionScopeRepository.cs line 48 closes a second Project and Task cycle. These paths combine independent commands. They establish no runtime recursion or shared transaction across all five modules.

The sensitivity calculation assigns GroupRepository, ChannelRepository and ResearchPlanRepository to their respective Group, Messaging and Planning semantics. It proposes IAM administration as steward of system_settings and Student as steward of export_package_grants given the visible grant issuer. Obtain owner review of other consumers before adoption. This removes 11 adapter crossings and two table crossings from the alternative count, leaving 32 non-seed sites, 175 cross-owner FKs and one Project–Task SCC. The source graph, schema and transactions remain unchanged. Retain the direction-specific contracts and [transaction obligations](transaction-obligations.md) regardless of this grouping.
