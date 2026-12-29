# IAM authority inventory and comparison protocol

See [Phase III qualification](phase3.md) for the latest experimental scope, replay and outstanding gates.

Draft for #3867, #3868 and #3871. Public source baseline 54dd6adb65d407fd900d12c78d61261023584f4b. Source review only. No runtime qualification, new permission, approved endpoint, dependency or change to the Web migration. Reviewed the controlled Workspace/Project decisions separately. Keep private material and raw evidence outside this tree.

## Evidence matrix

Paths below are relative to src unless stated. Line numbers refer to the pinned baseline. Each row describes the specific operation named. Avoid transferring a rule to unrelated operations.

| Actor and operation | Required scope and behavior observed in source | Evidence | Remaining verification |
| --- | --- | --- | --- |
| Browser principal, session validation | Cookie validation invokes the session service. Authentication alone cannot establish resource authority. | Coglatas.Web/Security/DbSessionCookieAuthenticationEvents.cs:42–123 | Session generation and device behavior across clients, #530 #773 #3875 |
| Invite recipient, account registration | The resolved invite path ensures tenant and workspace memberships before creating the session. A new tenant membership starts as Member even for a workspace manager. Suspended membership limits admission. | Coglatas.Application/Auth/AuthService.cs:393–510,624–681 | Reconcile any account-only fixture with its exact route. Do not generalize this flow to shared links or federation. #3875 |
| Tenant manager, list/issue/revoke | Resolve current tenant manager. An issue request requires a valid subject, scope and future expiration if supplied. workspace.create is tenant-scoped. | Coglatas.Application/Tenancy/CapabilityGrantService.cs:56–145,190–284 and Coglatas.Web/Controllers/CapabilityGrantsController.cs | Permission to inspect another person's effective access is a separate decision. #3870 |
| Active grant subject, lookup | Active current tenant/user/membership, valid scope, matching current slot, positive version, no revocation, start inclusive and expiry exclusive. Workspace lookup excludes deleted workspaces. | Coglatas.Application/Tenancy/CapabilityGrantEvaluator.cs:49–119 and Coglatas.Infrastructure/Persistence/CapabilityGrantRepository.cs:FindCurrentSlotAsync | Test refresh across transactions. Grant presence alone cannot decide archived writes. #3872 |
| Workspace member, project creation | Current active tenant, user and memberships, matching active workspace. Workspace manager or matching workspace/tenant delegation permits ungrouped creation. A manager of the requested active group can create within it. Platform status supplies no implicit access. | Coglatas.Application/Projects/CanonicalProjectCreateService.cs:38–86,142–195,345–424 and Coglatas.Web/Controllers/WorkspaceProjectsController.cs | Compare create-options, submitted group and persisted result. #3874 |
| Creator, non-default visibility | Requires both create authority and workspace management or project.visibility.manage delegation. Visibility permission alone does not authorize creation. | Same service:158–188 | Check both independent grants, revoke each and compare the resulting projection. #3874 |
| File reader vs sharing manager | Direct workspace file grants are distinct from tenant capability grants. Only a current workspace manager operates sharing controls. Recipient eligibility is evaluated separately. Changes audit and invalidate. | Coglatas.Application/Files/FileSharingService.cs:26–86,190–269 and docs/verification/p0-files-sharing-state.md | Verify disclosure, external eligibility changes and stale downloads against persisted authority. #3755 #3872 |
| Auditor vs operator | Separate audit capability keys exist. The sensitive metadata UI has its own authorization boundary. No general inspector, owner transfer or platform override inferred. | Coglatas.Application/Tenancy/CapabilityGrantEvaluator.cs:7–21 and docs/AI_CONTEXT.md (Admin audit UI) | Decide inspector audience, reason redaction, operator and last-owner limits. #3870 #3879 |

### Decisions for review

1. Preserve independent membership, resource and action checks. Distinguish an action a server evaluates from a capability that can be issued. The current service validates key syntax. The ten named literals are a drift inventory only. Before #3869 becomes authoritative, classify existing stored keys, dynamic consumers and their migration. Do not activate new keys by registration.
2. Share domain evaluation between enforcement and inspection. Require independent authority to inspect the subject and resource. A result can be allowed, denied or indeterminate. Recheck on execution. Do not expose hidden resources, unrelated identities or unsupported reason paths. A short-circuit evaluator may prove access without enumerating all paths. Mark explanation completeness separately. Preserve endpoint-specific hidden, forbidden and signed-out responses.
3. Prefer a read-only, one-action inspector before bulk queries. Re-evaluate after revocation. Never claim complete access removal from one revoked grant. Avoid hypothetical post-revoke predictions until supported. Treat expired and stale data as distinct from fresh decisions.
4. Keep current product enforcement as the baseline. #1147 owns endpoint drift, #1148 database isolation and #1150 realtime permission mapping. Existing #3750 and #3754 do not authorize new policies. #3755/#3756 retain final Web qualification. Resolve service actors, delegation and federation separately.

## Executable comparison inputs

Run from repository root with Python 3.10 or later.

    python3 experiments/iam/compare.py --keys src/Coglatas.Application/Tenancy/CapabilityGrantEvaluator.cs
    python3 experiments/iam/compare.py --self-test
    python3 experiments/iam/compare.py --export > inputs.json
    python3 experiments/iam/compare.py --check adapter-results.json

The literal scanner assumes the current source declaration style. It is not a C# parser. The self-test exercises the comparator with constructed answers. Only the final command consumes measured candidate output. Keep temporary files outside commits.

The input is an array of independent synthetic project creation attempts. Each adapter must seed only the inputs. Use one authenticated principal, valid unrelated fields, unique idempotency keys, a fixed UTC clock, an active workspace unless overridden, and active groups A and B in that workspace. Null workspaceRole means no membership. managedGroup identifies the only group managed by this user. createWorkspace and createTenant describe project.create at their respective scopes. visibilityGrant is workspace-scoped project.visibility.manage. Active grants have started and remain valid. For starts-now or expires-now set the indicated boundary exactly to the evaluation instant. Future means a later start. Revoked means a persisted revocation at or before evaluation. The other-tenant case requests a resource in U while the actor is operating in T.

Return a JSON array of objects with exactly id and outcome (allow or deny), one per input. Preserve separate evidence for HTTP status, redaction, reason, persisted effects and audit. Normalize an expected business rejection to deny only after verifying its cause. Setup errors, failures and unavailable decisions must fail the comparison. No adapter may read CASES or copy expected results. Use a separate process with just the exported inputs. Do not use elapsed Python checker time as engine latency.

## Candidate qualification plan

| Candidate | Scope to measure | Main question |
| --- | --- | --- |
| A | Incumbent domain path and migrated PostgreSQL | Do the hand-written cases match the actual command and committed effects? |
| B | ASP.NET Core resource authorization delegating to the same domain rules | Can it expose a safe decision without a second implementation or duplicate queries? |
| C | OpenFGA adapter with recorded model and tuple revision | Can the full application preserve tenant scope, eligibility, freshness and filtered lists? |
| D | SpiceDB adapter with recorded schema and consistency token | How do required read revisions, synchronization and operational load compare? |

Keep the same domain checks and transaction boundaries for all four. Report each engine's responsibilities separately. Screen Casbin.NET for an in-process alternative and defer Cedar/OPA evaluation to #3880 unless a concrete conditional rule requires it. No dependency selected.

1. Start with tests/Coglatas.Tests/PostgreSql/Wpc02CCanonicalProjectCreatePostgreSqlTests.cs (group scope, visibility, platform actor, create options and retry). Ensure the PostgreSQL connection is configured and prove migrations and test bodies actually ran. Use synthetic isolated data. Add separate paired pre/post-revoke tests, a synchronized pending write and dropped notification/reconnect. The 26 snapshots alone cannot establish ordering.
2. Block promotion on unexplained mismatches, unauthorized effects or disclosure. Compare exact visible sets and paging under identical data. Inject unavailable and delayed synchronization states in the isolated harness. Record authority commit, applied revision, evaluation and recovery. Do not permit stale authorization on failure.
3. Pin versions and configuration. Record host resources, database, client and network placement, warmup, seeds, sample counts, concurrency, throughput, p50/p95/p99, peak memory, CPU, queries and synchronization lag. Separate cold start, steady state and recovery. Repeat with matching workloads. Keep unmeasured cells empty.
4. Under #804 review exact packages, transitive dependencies, licensing, source and SBOM. Document rollback to incumbent with external writes disabled and replay reconciliation verified. Keep #3874 blocked until admitted. Independent assessment and runtime results remain pending.

## Phase III consumer check

Run `python registry.py`, `python test_mappings.py` and `python bindings.py` from this directory.
At the Phase II tip d546fc712 the historical count was 19 keys with 12 missing
consumer rows. The new inventory adds feedback.export.detail. Both export
modes occur as literals in event history and as constructed keys in results.
All 20 keys have examples. The independent test table pins the new references,
including the conjunctions in history. Source checks are drift alarms only.

The operation names are local review identifiers. Each row describes a
selected check or projection. The listed keys are neither sufficient conditions
nor an issuance allowlist. For example tenant audit approval requires view
first and does not follow from tenant management alone. The platform shortcut
is separate. History visibility cannot authorize an export. Own authoring is
an alternative path in the results helper. Unknown persisted values remain
unclassified. Grant issuance stays dynamic. No stored grants were inspected.

Open work includes exhaustive call-site and endpoint joins, test and audit
traceability, persisted scope distribution and transaction qualification.
The earlier evidence files describe their original revisions.

## Phase IV review bundle

Run from this directory with Python 3.12. Keep generated bundles outside the tree.

```sh
python registry.py
python test_mappings.py -v
python bindings.py > /tmp/observed.json
python bindings.py --check /tmp/observed.json
python bindings.py --openapi ../../artifacts/openapi/coglatas-openapi.json
```

The last command requires a matching generated artifact. It reuses the
existing P0 inventory and anonymous-operation validators. It preserves a
missing OpenAPI operationId as null. For a comparison with a previously
exported bundle, supply the same input mode to both commands. The comparison
checks the whole JSON value, including C#, TypeScript, localization names,
role evidence and coverage. Retain the bundle with its source revision.
Use method and path to join ledger or SDK records. P0 identifiers are local
review names. Generated metadata confers no visibility, execution or
assignment rights and carries no public explanation.

At the #3891 base, 20 observed capability keys have examples in 36 rows.
Four operation names overlap the 25 existing P0 sentinels. Project options,
Project creation, Workspace creation and Task creation have static checks
for controller route, handler call and declaration, redaction projection and,
for the three commands, audit literals and idempotency headers. The three
Project response records have 19 field names checked against Angular
declarations. The options request ID comes from the envelope. These lexical
checks are sensitive to source formatting and cannot prove DTO type, nullability,
handler execution, redaction correctness or emitted audit records.

WPC-DEC-031 supplies four expected role rows for independent review. They
do not activate #3893 or duplicate a role as a grant. The two Project keys
retain tenant and workspace grant scopes. A bound Group contributes creation
only. The generated coverage table supplies no expected authorization results.

Local Python verification passed 9/9 tests including removed mappings,
scope and projection mutations, missing source anchors, unsupported
contributions, changed consumer metadata and a synthetic OpenAPI control.
The actual generated OpenAPI, compiled SDK and desktop consumers remain
unverified. The 32 remaining operation rows and 21 remaining sentinels
are listed separately in the bundle. Runtime policy, CI and approval gates
are unchanged.
