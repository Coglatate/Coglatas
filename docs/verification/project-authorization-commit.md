# Project creation and list authorization

**P0 remains open.** The owner approved the following targets for implementation. This slice covers the canonical Project create command and Project list only. Related work includes #3867, #3872, #3874 and the Phase III experiments in [#3891](https://github.com/Coglatate/Coglatas/pull/3891). No engine, dependency or migration change.

## Classify by effects

| Operation | Target and scope |
| --- | --- |
| Grant, revoke, membership, ownership, role, visibility and lifecycle changes | Earlier committed loss of required authority must prevent the protected commit. The writer inventory below covers their effect **on Project creation**. Each writer's own authorization still needs qualification. |
| Create, activation, workflow transitions, destructive operations, access issuance, export release, replay and publication | Same commit-order rule. Creating a Project confers ownership and emits an authorization event. Only the canonical create path is covered here. The deprecated unscoped create remains disabled. |
| Queued jobs, notifications and realtime | Reauthorize execution and retries. Check recipient disclosure at dispatch, open and download. A database commit cannot recall bytes already delivered. |
| Reversible content-only edits | Require all authority reads and effects to fit a single serial history preserving dependencies and completed-before-start order. No reviewed Project or Task write qualifies for this exception. ProjectService.UpdateAsync publishes ProjectChanged. Task PATCH uses TaskCommandService.UpdateDetailsAsync, which can reconcile watches, notify on deadlines, change progress and publish TaskChanged. TaskSubresourceService comment edits can notify mentioned users. A private draft-only edit with no disclosure, notification, workflow or other effect could qualify only after proving the common serial order. Even legacy comment edits alter shared content and [read authority outside an atomic commit guarantee](project-comment-current-authority.md). Keep mixed and unclassified writes under the stricter target. |
| Lists, search, counts and options | One authorized snapshot for the logical response. Each later page, cursor request or open reauthorizes. The Project list uses page numbers. No cursor endpoint is added. |

## How the create transaction works

[CanonicalProjectCreateService](../../src/Coglatas.Application/Projects/CanonicalProjectCreateService.cs) captures all potential positive paths, including the Tenant fallback even when the Workspace grant suffices. The existing request validation and admission checks still run. A successful preflight cannot authorize commit.

[The PostgreSQL coordinator](../../src/Coglatas.Infrastructure/Persistence/EfCreateIdempotencyCoordinator.Project.cs) stages the request claim, Project, membership, audit and authorization event in the same transaction. Before commit it locks the relevant rows in the order below using `FOR SHARE`, with grants ordered by ID. A separate statement reads current facts after waits. The primary's `clock_timestamp()` supplies the final UTC decision instant F. [Application policy](../../src/Coglatas.Application/Projects/ProjectCreateAuthority.cs) requires grant start ≤ F < expiry and session expiry > F when present. A later deadline crossing does not undo the decision. The locks remain held until transaction end.

A continuously valid grant, governance role or bound Group manager path can supply create authority. Non-default visibility additionally needs governance or its own retained grant. A grant that disappears and returns under the same slot cannot restore the pending attempt. Row versions (`xmin`) are short-lived observations within the command. They are never published or used as durable identifiers. Changes to mandatory rows, including benign metadata updates, can conservatively reject a command. Session activity timestamps do not determine continuity. Existing grant preflight also uses the application clock, so skew may cause an earlier denial.

### Authority writers and participation

Every listed update or deletion of a locked supporting row conflicts with its shared lock, including ordinary EF writes and direct PostgreSQL updates. Earlier changes win the read after the wait. Later changes wait for transaction end. The guard does not rely on delivery of an event. New rows alone cannot supply a path absent at the initial observation. This assumes the current positive-path policy without negative grants. Future deny rules or predicates on absent rows require explicit coordination of insertions.

| Table in lock order | Facts and modifying paths |
| --- | --- |
| `users` | Active, undeleted account and session generation. AdminService.UpdateUserAsync, SuspendUserAsync, ActivateUserAsync, ArchiveUserAsync and ChangeSystemRoleAsync. SessionRepository.RevokeUserSessionsAsync rotates generation, including password and role changes. A platform role never substitutes for Project authority. |
| `sessions` | Exact actor session, generation, revocation and expiry. AuthService login, registration and password rotation issue sessions. Logout calls UserSessionService.RevokeSessionAsync. Bulk revocation updates sessions and the account. ValidateSessionAsync can update LastSeenAt, including realtime validation. Sessionless service fixtures omit this check. |
| `tenants` | TenantService.CreateTenantAsync and SuspendTenantAsync, ActivateTenantAsync or ArchiveTenantAsync through SetTenantStatusAsync. Archive marks deletion. |
| `tenant_users` | TenantService.AddCurrentTenantUserAsync, UpdateCurrentTenantUserAsync and RemoveCurrentTenantUserAsync. Status loss can also trigger session revocation. Invite acceptance may promote Invited. Registration and shared links can insert membership. |
| `workspaces` | WorkspaceService.CreateAsync, ArchiveAsync and RestoreAsync. Generic UpdateAsync rejects lifecycle changes. AdminService.ArchiveWorkspaceAsync also marks deletion. |
| `workspace_members` | WorkspaceService.CreateAsync, AddMemberAsync, UpdateMemberAsync and RemoveMemberAsync (suspension). AuthService invite acceptance can assign the invited role or activate Pending. RegisterBySharedLinkAsync and JoinBySharedLinkAsync insert memberships. |
| `groups` | For a bound Group require the current active Group in the same Workspace and Tenant. GroupService.CreateAsync, UpdateAsync (including status), ArchiveAsync and RestoreAsync. AdminService.ArchiveGroupAsync also marks deletion. |
| `group_members` | GroupService.CreateAsync, AddMemberAsync, UpdateMemberAsync and RemoveMemberAsync. Removal deletes the relationship. Only management of the submitted Group counts. |
| `capability_grants` | Both Tenant and Workspace slots for project.create and project.visibility.manage, including start, expiry, revocation and positive version. CapabilityGrantService.GrantAsync and RevokeAsync mutate the unique slot and advance its version. Shared registration's survey grant is unrelated. |

[AppDbContext](../../src/Coglatas.Infrastructure/Persistence/AppDbContext.cs) also locks existing Workspace or Group parents for tracked membership changes. The reviewed identity, tenancy, Workspace and grant mappings restrict parent deletion. The optional inviter reference can be cleared without changing eligibility. The admission review controller is marked NonController. Its membership stager inserts only. Startup SeedDefaultTenantAsync and SeedLocalAdminAsync create missing records. EnsureBootstrapAdminAsync can restore account, Tenant membership, default Workspace or owner membership. No direct invalidating bulk writer was identified in the reviewed worker entry points. This inventory does not certify external SQL, deployment scripts, or future writers.

## List comparison

[Project list tests](../../tests/Coglatas.Tests/PostgreSql/ProjectListSnapshotPostgreSqlTests.cs) retain an executable control for the earlier split count and page. Removing the sole explicit membership between statements produced total 1 with zero rows. One SQL statement returning a nullable ID plus scalar count preserved total 1 beyond the final page, the expected ID before revocation and zero on the next read. That projection does not cover later permission lookups or the ordinal search path.

[ProjectService](../../src/Coglatas.Application/Projects/ProjectService.cs) therefore uses one short [Repeatable Read transaction](../../src/Coglatas.Infrastructure/Persistence/ProjectRepository.cs) around session and tenant revalidation, the existing count and page, search fallback, activation and task creation permissions, and DTO assembly. This preserves Name/Id ties, empty pages and OrdinalIgnoreCase search without duplicating policy in SQL. An existing weaker transaction is rejected. A subsequent request starts over. The transaction can occupy a connection and retain older row versions while projecting a response. Unbounded search input materialization remains a cost.

## Acceptance evidence

The earlier Phase III baseline at `03c4c7473` allowed an in-flight create to return 201 after the sole grant was revoked. A fresh request returned 403. The earlier split list produced total 1 and zero rows. Those observations describe the pre-change behavior. The new tests assert the approved behavior on current production paths.

Local Windows run on the source and tests in `7899c102d` over main `f43003af8`, SDK 11.0.101, disposable PostgreSQL 18.7. The combined selection passed **394/394** with zero skips and exit zero. These include unit and contract tests. Hosted tests use Kestrel, real cookie and CSRF clients, the development Tenant header, migrated databases and EF interceptors to control scheduling. No replacement authorization evaluator.

| Check | Observation |
| --- | --- |
| [Revoke before final check](../../tests/Coglatas.Tests/PostgreSql/ProjectCreateCommitOrderHostedHttpTests.cs) | Real grant and revoke requests returned 200. Pending creation returned 403 with no Project, initial owner membership, request claim, ProjectCreated audit or success invalidation. The revocation retained its own audit and event. |
| Guarded creation first | PostgreSQL reported the pending HTTP revocation waiting on the creation backend via pg_blocking_pids. Creation returned 201 with one effect set. Revocation then completed and the next create was denied. |
| Alternate path and restored slot | A continuously valid Tenant grant retained authority despite Workspace grant loss. Regrant of the sole slot did not revive the pending attempt. The same key could create on a fresh request. |
| [Clock and transaction retry](../../tests/Coglatas.Tests/PostgreSql/ProjectCreateClockHostedHttpTests.cs) | Time crossed the deadline after F and creation committed. Injecting PostgreSQL 40001 after F instead forced a fresh attempt. The later sample denied an expired grant and left no effects. Continuous authority yielded one success. Three forced aborts yielded 409 with no effects. |
| [Boundary equality](../../tests/Coglatas.Tests/Projects/Wpc02CCanonicalProjectCreateAuthorityTests.cs) | Pure policy tests allow one microsecond before expiry and deny equality for session, create grant and required visibility grant. |
| List HTTP | Concurrent Workspace suspension preserved current rows, fields, total and task permission together, including the search fallback. Empty pages retained totals. The next request saw no rows or protected title. Tenant suspension before the snapshot yielded 401. |

Reproduce in a clean worktree with POSTGRES_TEST_CONNECTION_STRING set to an isolated test cluster with database creation rights.

```powershell
if (!$env:POSTGRES_TEST_CONNECTION_STRING) { throw 'A disposable PostgreSQL cluster is required.' }
$env:COGLATAS_TEST_USE_MIGRATED_TEMPLATE = 'true'
$filter = 'FullyQualifiedName~ProjectCreateCommitOrder_|FullyQualifiedName~ProjectCreateClock_|FullyQualifiedName~Wpc02CCanonicalProjectCreate|FullyQualifiedName~ProjectListSnapshot|FullyQualifiedName~ProjectListQueryRegressionTests|FullyQualifiedName~ProjectServiceTests'
dotnet test tests/Coglatas.Tests -m:1 -p:RestoreLockedMode=true --filter $filter --logger "trx;LogFileName=project-authorization.trx"
```

## Fixed role template comparison

[ProjectCreateRoleTemplate](../../src/Coglatas.Application/Projects/ProjectCreateRoleTemplate.cs) is a pure WPC-DEC-031 candidate used only by tests. The service, Group query and transaction coordinator keep their existing decisions. No template issues or revokes a grant. A role assignment and each direct grant keep their own lifetime.

| Source after validation | Create | Select non-default visibility |
| --- | --- | --- |
| Workspace Owner or Admin | Any eligible target in this Workspace | Yes |
| Group Owner or Admin | Only that active, bound Group | No |
| Other Workspace or Group roles | No contribution | No contribution |
| Active Tenant or Workspace grant | Only with `project.create` | Only with `project.visibility.manage` |

Default visibility still requires creation authority. Membership, archive status, identity, resource scope and time checks remain mandatory. The template has no power to restore a Workspace or change Project read permissions.

- [Decision comparison](../../tests/Coglatas.Tests/Projects/Wpc02CCanonicalProjectCreateRoleTemplateTests.cs) checks 5 Workspace roles × 3 targets × 4 create grant combinations × 4 visibility grant combinations × 3 visibility levels. The expected 588 allows and 132 denials are a bounded oracle. The slots represent already scoped grants. A test adapter passes the original revisions and grant records into the existing commit check. The adapter requires both Workspace contributions to match because the current snapshot has one Workspace manager flag. Splitting those permissions would require a different snapshot.
- [Migrated PostgreSQL comparisons](../../tests/Coglatas.Tests/PostgreSql/Wpc02CCanonicalProjectCreatePostgreSqlTests.RoleTemplates.cs) use one real service command per attempt. They check Group Admin scope, options, denial targets, a surviving direct grant, archive and restore, ownership, idempotency, audit and outbox effects. Fixture edits exercise state transitions separately from authorization of the writers.
- The filter above includes both suites and separate Project list regressions. Require executed tests with zero skips and compare IDs, permissions, field disclosure and totals independently. Earlier run counts do not qualify this pilot. Removing the candidate and its two test files rolls back the comparison without changing stored assignments.

## Remaining P0 gates

- The guard delays competing changes while held, including urgent revocations. Broad account and parent locks can contend with unrelated work. Different writer lock orders can deadlock. Measure wait distributions, timeouts and realistic hot scopes separately. A blocked backend is evidence of ordering only.
- Only confirmed PostgreSQL 40001 and 40P01 failures retry, at most three attempts with 20 and 40 ms delays. The request retains its original authority paths and key, clears tracked state and rechecks facts. Denials and cancellations are terminal. The test injects a server abort. Natural deadlocks, ambiguous commit recovery and failure during response delivery remain unqualified.
- Exercise in-flight account, session, Tenant, Workspace, Group, visibility and membership changes through their own writers, including multiple simultaneous changes. Qualify each authority writer's own ordering and any new negative policy or external writer.
- Apply these targets across other list, disclosure, delivery and workflow operations. No production serial-order exception has been qualified. Full solution, browser, CI and operational load evidence are separate.
