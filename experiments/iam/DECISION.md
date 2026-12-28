# Proposed ADR | Keep application authority and relational enforcement

Status proposed under #3867. Phase II supersedes the historical findings below. See [qualification and replay](phase2.md), [machine evidence](phase2.json), [follow-on contracts](extensions.md) and [remaining scenarios](scenarios.csv).

## Decision

Choose A with the responsibility split in F. Keep canonical authority in PostgreSQL, trusted evaluation in Application, authorized relational predicates before aggregation or pagination, and final write enforcement in the transaction owner. Retain ASP.NET Core for authentication and request integration. Keep its authorization wrapper optional. Do not switch any production evaluator.

| Alternative | Decision and evidence |
| --- | --- |
| A, application | Preferred starting point. All 33 command outcomes and effect counts were retained. Reuse existing domain evaluators, explicitly classify failures and share stable key bindings. |
| B, ASP.NET Core | Optional transport integration. The failure reason can preserve codes for one requirement. The bridge replicated the typed answer. Neither removed context loading, error mapping or write checks. Keep direct application enforcement as default. |
| C, Casbin.NET | Defer. One inheritance edge was cheap to change, but trusted membership, time, group, scope and lifecycle projection, reload ordering and SQL remain ours. No net simplification demonstrated. |
| D, OpenFGA | Defer. Real batch and lookup worked. One attempt object per decision offers no demonstrated advantage over current joins. Model identity cannot attest to source freshness. Dependency triage required. |
| E, SpiceDB | Defer. A write token provides useful read-after-write behavior within the projection. It cannot cover an undelivered database change. Revisit with an admitted deep relationship workload. |
| F, split evaluation | Adopt the design distinction between resource decisions, collection predicates, disclosure and transactional guards. Preserve one policy owner and test equivalence. No extra runtime required. |
| G, conditional provider | Defer Cedar and OPA. No approved authoring, organizational precedence or trusted device model justifies a second policy lifecycle. See extensions.md. |

Identity records, sessions, membership, roles, grants and resource relationships stay in Coglatas persistence. Web authenticates and resolves tenant context. Application validates current scope, conditional policy and business invariants. The use case produces a typed decision separate from validation, dependency failures and cancellation. Infrastructure executes authorized SQL and transaction mechanics. The application owns audit and invalidation intent, atomic staging and audience-specific explanations. Web owns endpoint envelopes and uses the existing redaction projection. Workers reauthorize at use. Inspection requires its own permission. Explain only disclosed paths, indicate incomplete coverage and never infer loss of all access from a revoked grant.

## External projection decision

Engine ownership would introduce a second write authority. Synchronous dual writes leave a partial-commit interval. If an approved use case later warrants a derived store, stage tenant-partitioned relationship changes with the authoritative transaction. Assign contiguous per-partition offsets and immutable event IDs. Apply idempotent desired state, checkpoint after acknowledgment, retry with bounded backoff and quarantine gaps. Keep model version, source offset and engine token distinct. Reject stale decisions or fall back to current SQL. A missing invalidation cannot extend access.

The synthetic ordering controls suppressed duplicates, detected gaps and withheld stale results. Delayed deletion still allowed access on both engines until applied. No crash-safe checkpoint was tested. Before admission, restore a consistent database backup, rebuild a separate tenant namespace from a snapshot, replay later offsets, compare authorized IDs and verify drift periodically. Fence reads during recovery. Prove restart, delayed delivery, deletion, missed invalidation and tenant isolation before relying on any projection. Removal stops projection consumers, drains or archives their events and drops only disposable derived data.

## Approval and reversal

1. **Recommendation** requests owner agreement on responsibility boundaries. This document grants no approval.
2. **Experimental qualification** remains partial. Reconcile unclassified consumers, prove endpoint-specific failure precedence, all list strategies and write ordering, and obtain independent review. Owners decide the linearization point by operation, safe inspector audience and admissible freshness.
3. **Dependency approval** remains separate under #804. No new production package or service recommended. Keep #1128 and SEC-ARCH checks independent.
4. **Implementation approval** should first cover non-authoritative key validation and a single typed Project-create projection alongside incumbent results. Preserve persisted keys and current controllers. Compare outcomes, exact bodies, SQL sets, counts, audit and outbox without executing a command twice. Trial a focused transactional guard only after the invariant is approved.
5. **Activation approval** requires a separate decision per operation. Keep the incumbent until differential and concurrency gates pass. Stop rollout on masking, count, stale-allow or side-effect drift. Disable comparison, restore existing dispatch and remove generated consumers without rewriting grant slots. No backfill, policy authoring or service cutover is authorized.

## Historical Phase I record


Status proposed, pending owner review under #3867. No change to production authority, schemas, checks, Web or Avalonia dependencies. Read RESULTS.md for measured scope.

## Coverage and contract

Run python experiments/iam/inventory.py for machine-readable source locations and references. On the pinned application tree the scanner found 572 controller HTTP attributes and one path/verb match for each of the 25 P0 sentinels. That leaves 547 attribute occurrences outside those matches. Prefixes and constraints are approximated. Runtime descriptors, inherited actions, Minimal APIs, Hub methods and workers need independent reconciliation under #1147 and #1150. operations.csv joins selected actions to authority evidence. Entries citing AI_CONTEXT are documented behavior. Unknown entries are review tasks. None establishes full coverage.

WorkspaceProjectsController calls the canonical service for options and submission. Project creation needs current tenant, user and workspace membership, then a managing role, a scoped grant or management of the submitted group. Non-default visibility requires another decision. The Angular create dialog uses server options and preserves retry identity. Options can become stale. A command must recheck even after successful preflight. Realtime registration separately verifies session, flags, tenant and exact subject or resource visibility in HubSubscriptionAuthorizer. A successful subscription proves no continuing right to delivery. Recheck at publication, clear protected projections on invalidation and refetch after reconnect. Delivery ordering remains unqualified.

Run python experiments/iam/registry.py to validate duplicate identities, invalid scope, implicit assignment, unknown lookup, deterministic serialization, ten central literals and nine additional SurveyManagement literals. The latter flow through workspace-scoped helpers including AqSurveyManagementService.HasAsync. This is a partial consumer inventory. It cannot discover every computed string. CapabilityGrantService accepts syntactically valid keys and independently checks tenant management, scope and eligibility. Shared registration can persist survey.own.author. Keep ordinal wire IDs. The same string may name an action and a capability. The experiment issues nothing. A future manager must pass an independently approved issuance matrix, with no implicit redelegation or role CRUD. Before enforcement, compare grouped CapabilityKey and ScopeType values on authorized snapshots with registry versions. Preserve unknown slots unchanged and flag them for private review. No production slot census was performed.

contract.ts describes a boundary only. Backend authentication supplies the subject. Application policies own context and revisions. A null authority revision cannot prove freshness. Reauthorize the inspector before evaluating a target, redact provenance by audience, and mark short-circuit paths partial. Do not expose subject existence through failure text. Neither an explanation nor a cached allow authorizes a write. A cancelled or unavailable provider stops enforcement and preserves the endpoint's dependency semantics. This interface is not wired into production or the probes.

## Alternatives and ownership

| Option | Finding and consequence |
| --- | --- |
| Application plus typed registry | Keep temporarily. A preserves differentiated errors and persisted effects. The registry can detect drift without a second writer. Test scope and lifecycle changes before any enforcement. |
| ASP.NET Core plus application | B reused current options and kept command enforcement. Successful submissions repeat authorization work. Denials lose information. Reject this boolean wrapper as a drop-in replacement. Next try one domain decision with an internal typed failure and an optional framework projection. |
| External relationship engine | Unproven. A graph alone cannot own local transactional invariants. Require evidence that reusable traversal or complete resource enumeration offsets extra stores, synchronization and on-call ownership. |
| Graph plus contextual rules | graph.py projects eligibility and time in the application. Engines combine relationships. Per-attempt facts avoid shared-state leakage but do not test graph reuse, delegation chains or synchronization. |
| Graph plus SQL | Keep tenant and lifecycle predicates in SQL. Join complete revision-matched relationship sets before search, deterministic ordering, count and page. Refuse stale or incomplete sets. Compare exact IDs, total and redacted fields against application queries. Never authorize only a bounded candidate page. |
| Replaceable provider | Limit interchange to read-only relationship inputs until authority revision, unavailability and recovery semantics are qualified. Keep write enforcement with the transaction owner. |

DbSearchService composes workspace membership predicates before materialization on scoped paths. Existing batch tests establish limited activation and suspension behavior. Neither probe implements arbitrary enumeration, nested search or exact counts. File HTTP tests are independent controls. RLS remains under #1148 and #1156–1158. No bypass or deployed isolation claim follows.

Keep identity, sessions, membership, roles, grant issuance and graph source records with Coglatas. Application owns policy, conditions, business invariants, authorization, redaction and authorized queries. Infrastructure persists transactions, audit and outbox. Web maps endpoint outcomes. Clients discard invalidated projections. An external graph would be a rebuildable projection. Operations would own monitored backlog, backup/restore, compatibility and reconciliation. Do not serve decisions after revision gaps until a trusted refresh.

Casbin.NET could model role relationships but no reviewed mapping yet covers SQL completeness, revocation barriers and disclosure without custom adapters. Defer executable admission. Cedar and OPA warrant a controlled #3880 experiment if new contextual policies justify a separate policy lifecycle. No licensing or suitability rejection is implied.

## Reproduction and gates

Use a dedicated disposable Compose project in experiments/iam. Run docker compose up -d, wait for both APIs to be ready, then from a POSIX shell run:

    python compare.py --export > inputs.json
    for engine in openfga spicedb; do
      python graph.py "$engine" < inputs.json > "$engine.json" 2> "$engine.log" || exit 1
      python compare.py --check "$engine.json" || exit 1
    done
    docker compose down

Use cleanup even on failure. Keep run outputs untracked. Both images are version-tagged. No available Docker runtime or functioning WSL disk on the test host. Only Python syntax checked for these adapters. Model IDs do not prove tuple freshness. SpiceDB tokens constrain graph reads only. API compatibility, image digests, signatures, SBOM, license admission, resource lookup and fault recovery remain open. The local npm tool audit returned zero findings and the test-project transitive NuGet vulnerability query reported none. The helper package declares MIT, TypeScript and Playwright Core Apache 2.0. This does not qualify bundled binaries or the repository as a whole.

mock.html is a standalone synthetic proposal for #3873. No dedicated MockApp tree was found on main or the inspected Web integration head. It does not modify the production UI or establish admission. Run node experiments/iam/mock.cjs with playwright-core 1.64.1 and Chromium installed. Offline Chromium 156.0.8078.4 passed five scenarios at 320px with Enter submission. Focused Angular project-create and capability-grant tests passed 38/38. Additional Hub/session/audit-filtered suite passed 51/51. TypeScript 6.0.3 strict no-emit check passed. Full accessibility, manual navigation, zoom, assistive technology and a real permission inspector remain open.

## Migration and reversal

1. Reconcile runtime descriptors, issuer inputs and private stored-key counts. Approve registry ownership, audience and disclosure rules before binding APIs.
2. Replay the same corpus through hosted endpoints, including 401/403/404/409 and dependency failures. Pause after approval, commit revocation, release the pending write and verify all effects. Test the inverse order too.
3. Run disposable graph adapters and independent list oracles. Inject lag, duplicate events, outages, rollback and missing invalidations. Require a monotonic application watermark, idempotent replay and a verified rebuild.
4. Only after #804 and security, operations and owner approval, consider read-only shadow comparison. Retain existing enforcement and monitor drift without sensitive traces. Require separate approval for any production switch or #3874 admission.
5. Roll back by disabling shadow reads and projection writes, draining pending work, comparing authoritative records, removing disposable stores and reverting experiment files. No destructive grant migration or external dependency is needed for these drafts.
