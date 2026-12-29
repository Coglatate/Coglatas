# IAM operation inventory and migration order

This is a static review at [#3893](https://github.com/Coglatate/Coglatas/pull/3893), commit `9614d5a94d5868e5dfa93e7b0dc845fe827cc707`. The [inventory](iam-authorization-inventory.json) preserves all 36 operation IDs in the [separate Phase III sample](https://github.com/Coglatate/Coglatas/blob/03c4c74739761f3890f48b066e00c315f15a82f4/experiments/iam/operations.csv) and adds 37. These 73 paths include metadata, legacy helpers, gated work and client recovery. They do not count distinct endpoints or establish runtime coverage. No domain receives qualification credit from a source match.

Read rows using `columns`. Each anchor combines a source prefix, relative path and literal symbol. C# paths omit the extension. The target describes the required guarantee. The boundary records the observed mechanism or missing evidence. The writers field joins to examples of relevant mutators. Authentication and tenant isolation apply independently. A canonical service can still lack a protected commit. An eligible mapping still requires equivalence evidence. A duplication label identifies overlapping clauses, without authorizing deletion. See [the commit-order review](project-authorization-commit.md) for lock ordering, clock, retry and rollback details.

## Migration matrix

Each row groups one proposed migration family. All ten require independent point, collection, mutation, persisted-effect and disclosure evidence before a family passes. Include earlier and later authority changes, expiry, retries, rollback and fresh requests. A verified subset does not qualify the rest of its family.

| Order and family | Preserve | Next missing evidence |
| --- | --- | --- |
| 1 Workspace | Tenant management or scoped delegation for creation. The SystemAdmin shortcut on active Workspace management differs from archived governance. | Compare creation options with writes, last-owner handling, membership changes and dashboard predicates under revocation. |
| 2 Group | Active Adviser fallback on create. Management via Workspace authority or visible parent plus Group role. Active status for ordinary read. | Distinguish archived management from ordinary detail and list. Verify role removal against pending changes and delivery. |
| 3 Project | Canonical creation, list-only history, visibility authority, lifecycle and explicit restore provenance differ. | Qualify activation, visibility, membership, archive, recovery, legacy comments and search separately. Reconcile both membership writers. |
| 4 Task | Project access, assignment, reviewer, version and transition constraints. | Compare task options and rows against commands, deadline/watch effects and blocked-reason redaction. |
| 5 Files | Direct sharing baseline, recipient grants and download tokens have distinct lifetimes. | Shared page currently checks individual attachments. Prove SQL eligibility, totals, sharing version, storage compensation and release after revocation. |
| 6 Conversations and Channels | Participant, channel membership, parent visibility and thread posting differ. | Verify send and retry against removed membership, search snippets, read state and dispatch. |
| 7 Forms and Surveys | Current parent, managed versus own authoring, event-specific grants and per-mode export rights. | Exercise invitation version changes, field redaction and final release. Stored-grant code alone gives no activation evidence. |
| 8 Goals, Milestones and Gantt | Project read and versioned schedule edits are separate. | Map Goals from authoritative operations before proposing a role. Compare chart projection, cross-project filters and edit commands. |
| 9 Approvals and Workflows | Audit review differs from approval. Task transitions and feedback decisions have their own conditions. | Resolve the general approval mapping under #3879 and verify specific transitions independently. |
| 10 Audit, exports, integrations and platform | Separate view, review, approve, export and sensitive data. Keep platform authority separate from Tenant management. | Verify actor admission, redaction and dispatch. Workload token validation alone cannot qualify workload use under #3877. |

## Phase IV changes since the inventory

The baseline rows remain pinned to #3893 for comparison. The following changes supersede the earlier descriptions on this branch.

* `project.template` now contributes to the runtime [Project creation guard](iam-phase-iv.md). No new grant rows or configurable policy.
* Workspace view, contribution, operational management, governance and restore now share an active membership role. Only the active Workspace branch admits the existing platform management shortcut. Historical governance requires an active managing member. Restore requires the Owner. Group creation retains the separate Adviser rule.
* `group.member.change` now stages a required user-targeted authorization invalidation on add, role update and removal. The payload has a null resource ID and no names or role. An unroutable tenant, empty recipient or known staging failure rejects before changing membership or audit state. The caller still owns any outer transaction. Dispatch, archive fan-out and the writer's own commit-order protection remain unqualified.
* The historical comparison uses the same lexical checker on both trees. In ea766197e, direct role condition lines went from 180 to 179, explicit Owner/Admin pairs from 33 to 31 and helper calls from 20 to 15. The Project selection went from three to one pair and five to two calls. Named key references increased from 55 to 61 across production sources as provenance and explanation became explicit. The 10 named capability literals, 13 authorization service declarations and 12 project-reference lines did not change. A new Project capability still needs explicit eligibility, SQL admission, decision, projection and test review. No claim of a repository-wide reduction in maintenance effort.

## Verification scope

The independent matrices in [Workspace decisions](../../tests/Coglatas.Tests/Workspaces/Wpc02AWorkspaceAuthorizationTests.Roles.cs), [creation](../../tests/Coglatas.Tests/PostgreSql/Wpc02BCapabilityGrantWorkspaceGeneralPostgreSqlTests.Roles.cs) and [Groups](../../tests/Coglatas.Tests/Groups/GroupServiceUpdateValidationTests.Roles.cs) passed before consolidation at 5ce1a0180. There are 192 synthetic Workspace states with five decisions each, 80 migrated creation-admission cases with 22 allows and 75 migrated Group states. The Group test compares detail, exact list, manage and create decisions, and attempts a denied and a successful write inside a caller transaction with recorded audit calls. It does not attest durable audit delivery. The [Group invalidation tests](../../tests/Coglatas.Tests/Groups/GroupServiceUpdateValidationTests.Invalidation.cs) examine routing, payload, staging failures and later caller saves. Angular tests use a fake transport. No claim of complete client recovery or real-time delivery follows.

Run the following additional selection with a disposable migrated PostgreSQL cluster, alongside the [Project filter](project-authorization-commit.md).

~~~powershell
$filter = 'FullyQualifiedName~WorkspaceRoleMatrix|FullyQualifiedName~Wpc02BCapabilityGrantWorkspaceGeneralPostgreSqlTests|FullyQualifiedName~GroupServiceUpdateValidationTests|FullyQualifiedName~OrganizationAuthorizationTests|FullyQualifiedName~ProjectCreateInspectionTests|FullyQualifiedName~WorkspaceMemberManagementCommandCorrespondenceTests'
dotnet test tests/Coglatas.Tests -m:1 -p:RestoreLockedMode=true --filter $filter
npm --prefix frontend test -- --include=src/app/core/realtime/realtime.facade.spec.ts
~~~

## Propagation and stale state

- Follow `grant.issue`, `grant.revoke`, `project.visibility` and `project.member.change` into `authorization.invalidate`. A required event can fail staging. Check the writer's transaction and recipient set before claiming delivery. The original Group membership path lacked a direct publisher. The Phase IV change above closes the staging gap only.
- `hub.subscribe` and `hub.dispatch` are separate checks. Dispatch has a distinct authorization-invalidation branch. Ordinary content paths check current session and event-specific recipient eligibility. Recheck delayed, duplicated and replayed work. Do not grant a subscription because an earlier message arrived.
- Angular's [realtime facade](../../frontend/src/app/core/realtime/realtime.facade.ts) clears active Workspace and notification context and invokes registered clearers. Session and Tenant resets also clear desired subscriptions. [Auth session](../../frontend/src/app/core/auth/auth-session.facade.ts) supplies separate current-user and context refreshes. Test late responses after each boundary using `client.pending` and `client.search`. Prove that an older request cannot restore a cleared dialog or protected cache.
- Explicitly test navigation, details, search, current-user permissions, notifications and pending submissions after missed, reordered and duplicate events and reconnects. Revalidate mutations and opens on the server, including exports and downloads. Already delivered bytes cannot be recalled. Apply the same recovery requirements to a future Avalonia consumer. No production client change or parity claim.

## Structural check

Run from the root of the target checkout with Node and Git. The script reads its adjacent repository's inventory and the target checkout's tracked working files. Stage new source files before comparison. Include `--prior` only when the separate Phase III commit is available locally. It checks the exact CSV operation IDs without fetching. Use `--details` to locate each match.

```powershell
node tools/iam-inventory/check.mjs --prior
node tools/iam-inventory/check.mjs --details
```

The checker rejects duplicate IDs, invalid classifications, unknown boundaries, missing reference files and missing anchor text. First matching lines can be calls or declarations. A passing result cannot detect a changed meaning at an unchanged anchor. The inventory remains pinned to its source revision when measuring another checkout.

At the pinned revision the checker resolved 109 anchors. The scan counted 10 role enum declaration lines in two files, 180 direct role condition lines in 55 files, 33 Workspace/Group Owner–Admin pair lines in 18 files, 20 helper call lines in 10 files, 13 authorization service declaration lines, 10 capability literals in the evaluator file, 55 named capability reference lines in 22 files and 21 Angular clearer registration lines. It counted 12 project-reference lines including the backend test project, and 25 test attribute lines across six WPC canonical creation files. These are lexical counts, not unique rules, oracle coverage or executed tests. They exclude migrations, Testing and hosted output. Multiline conditions, alternate syntax and dynamic keys can escape detection. Comments, seed code and other non-policy text may match. No timing or throughput measurements apply.

The five-file selection covers the canonical service, authority snapshot, role template, PostgreSQL coordinator partial and OrganizationRepositories. The last file includes unrelated operations. At #3893, three Owner–Admin pair lines occurred in two files and five role-helper lines in two files. The comparison-only template repeated two pairs from AuthorizationRoles. A management-role change must also address SQL group selection and independent expected decisions. Replacing the two template pairs with existing management helpers can remove two maintained clauses. It cannot eliminate the relational predicate or make a newly registered capability executable.
