# Phase IV ? Project authorization

Review candidate above #3893. #3867 and P0 stay open. [Migration matrix and inventory](iam-domain-migration.md) ? [transaction, writers and rollback](project-authorization-commit.md) ? [Phase III evidence](https://github.com/Coglatate/Coglatas/blob/03c4c74739761f3890f48b066e00c315f15a82f4/experiments/iam/phase3.md).

## Runtime boundary

~~~mermaid
flowchart LR
  HTTP[ASP.NET session and tenant] --> App[Application service]
  App --> Gate[Actor, membership, lifecycle, target]
  Gate --> Template[ProjectCreateRoleTemplate]
  Template --> Roles[AuthorizationRoles]
  Gate --> Grant[Scoped direct grant evaluator]
  App --> Commit[IProjectCreateCommit]
  PG[PostgreSQL coordinator] -. implements .-> Commit
  PG --> Facts[ProjectCreateAuthority]
  Facts --> Template
  Facts --> Evidence[AuthorityContribution of typed origin]
  App --> Decision[CheckAgainst]
  Decision --> Facts
  Inspection[Unregistered inspection] --> Decision
  List[Project list] --> RR[Repeatable Read]
  RR --> Query[ProjectReadScope and batched projections]
~~~

Application owns meaning. PostgreSQL supplies facts. The .NET role mapping uses the existing typed Workspace and Group management helpers. An expansion of either helper now requires explicit review of Project creation, Group options SQL and the independent matrix. Membership is a prerequisite even with a direct grant. Tenant and Workspace grants authorize only the exact key at their own scope. Workspace managers contribute both creation and visibility selection. Managers of the active bound Group contribute only creation. No Group on the command means no Group contribution. Default visibility never supplies creation. Unknown enumeration values supply no role authority. The final reader requires canonical persisted enum names. Audit legacy spellings before rollout because numeric, composite or padded manager strings previously accepted by Enum.TryParse can now be denied. Normal EF writes use the enum name. No migration or repair is implied.

The preflight preserves validation order and short-circuiting. Options are advisory and do not guarantee one snapshot across their separate reads. The Group query, list predicate, row ordering, SQL joins, filters and lock sequence remain unchanged. The authority SELECT additionally projects two membership IDs and the grant scope discriminator. The key, grant ID, revision, inclusive start and exclusive expiry travel together. The SQL predicate binds each grant to the subject and exact scope. Workspace membership and parent lifecycle continuity remain mandatory even if a delegated grant survives. Group membership is an optional source, while the bound Group itself is a mandatory target. Role intervals are unknown beyond the observed membership revisions. No event or cache can be used as commit authority.

## Continuity specification

For the fixed request let S(t) be the set of eligible contributions observed at t, with equality over tenant, subject, source kind, scope, assignment ID, capability, revision and interval. At the final database sample F after locking, require all mandatory checks and unchanged request scope. Let R = S(initial) ? S(F). Require creation in R and, for a non-default selection, visibility management in R. Each existential witness can differ. Replacing the only assignment changes at least one equality coordinate, excluding that witness. Removing one witness cannot eliminate a distinct common witness. A missing mandatory fact rejects before this intersection. These implications follow by set membership assuming faithful reads, stable identities and revisions that change on each relevant write. The argument does not prove those assumptions, protection from out-of-band writers, or continuous real-time validity between arbitrary samples. PostgreSQL row observations are command-local. A changed mandatory row can conservatively reject a valid fresh request. No public revision or durable history is inferred.

The transaction retains the initial sample across confirmed database aborts. Recheck after waits and on retry. See the linked writer inventory for the exact lock scope, expiry boundary, rollback and unknown-commit limits. Keep the existing guarded staging hook for this effect set. A global transaction wrapper cannot choose rows, deadlines, side effects or retry safety for other commands. The injected deadlock code tests recovery only. No natural deadlock frequency, latency or throughput claim under #1128.

## Evidence design

* The independent stable table spans 5 Workspace roles ? 3 Group contexts ? 16 grant masks ? 3 visibilities. The migrated service oracle expects 588 unique created IDs with matching owner memberships and 132 denials. It also checks typed targets, total claims, audits, events and exactly four fixture slots. The fixture changes roles and grants directly. It does not qualify administrative writers or session middleware.
* The history oracle checks 16 initial masks ? 16 final masks ? 16 replacement masks, with 2 visibility decisions per triple. The independent expected intersection uses integer masks. These are 4,096 bounded inputs including equivalent histories. A separate set checks changes of tenant, subject, session, Workspace, Group, assignment and lifetime.
* Hosted HTTP tests use cookies and migrated data. Compare exact IDs, totals, page boundaries, fields and permissions for two eligible Projects, hidden controls, ordinal search, later opens and membership loss. Retain the split-query negative control. Search may materialize the authorized candidate set before ordinal matching. This has an unbounded cost. Do not generalize to all queries or cached projections.
* Reuse #3891's native Where, LINQKit and Ardalis comparison. No package or external policy store is justified. The [registry extension](https://github.com/Coglatate/Coglatas/pull/3895) is advisory. Declaration alone never creates an executable, assignable or discoverable capability.

## Inspection contract v1

[ProjectCreateInspection](../../src/Coglatas.Application/Projects/ProjectCreateInspection.cs) is an unregistered Application boundary. It cannot be used by HTTP clients. A trusted reader would independently authenticate the inspector, authorize subject, tenant, action, Workspace, optional Group and disclosure together, and supply an admitted snapshot. The operation is fixed to Project creation at one target with one visibility. No reader implementation or administrator privilege is approved. Null or mismatched admission, hidden resources, archive, invalid session and missing mandatory authority all map to Unavailable with no time or sources. Dependency failures propagate and must never produce eligibility. An admitted capability denial carries a bounded reason only. A positive projection returns distinct source categories and observation time. No subject IDs, assignment IDs, tokens or revisions. For example, two creation sources WorkspaceRole and TenantGrant can become WorkspaceRole after revoke. The result remains partial. Expired and revoked history, counterfactuals, browser session and successful execution are outside this projection. Never reuse it to authorize a request.

## Extraction and decisions

Only the value equality and half-open lifetime primitive in [AuthorityContribution](../../src/Coglatas.Application/Common/AuthorityContribution.cs) currently needs only the BCL. A synthetic studio seat exercises an unrelated origin and action. Keep Project origins, manager mapping, redaction, typed failures and query semantics in the product. Keep ASP.NET, Npgsql and EF behind adapters. No new assembly or repository. A future module can reuse the primitive and staging patterns but must identify its own scope, writers and invariants. No portable provider or independently versioned package has qualified.

| Decision | Recommendation and consequence |
| --- | --- |
| #3870 / #3874 inspector admission | Prefer a separately authorized, audited one-target read after explicit disclosure approval. Broad Tenant admin inheritance could expose hidden identities. Keep it disconnected until then. |
| #3872 consistency | Keep strict commit-order for mixed-effect commands. Prove a common serial order before any content-only exception. Lock duration and rejection costs remain unknown. |
| #3869 / #3863 / #1147 | Review real API, SDK and consumer bindings before any generated enforcement. Keep hand-authored expectations independent. |
| #1144?#1152, #1156?#1158 | Formal owner mapping, all-table RLS and realtime/service qualification remain separate. No Enforce, new dependency, production Avalonia, custom role, federation, deployment or merge approval follows. |

Roll back the Phase IV commits together above the comparison branch, retaining the #3892 guard. Stored grants and assignments require no conversion.
