# Proposed amendment to ADR 1 · Keep production Kernel empty

Refs #3899, #3902, #3903, #3906, #3909. Decision status **PROPOSED**. The
[evidence procedure](README.md) uses #3915 and #3916 over product
`bfb5a9897da16db04795b6c7b6684aa413d977d6`. No runtime, package or extraction approval.

## Decision

A Kernel could carry a small invariant with one meaning and one release
obligation across independently maintained contexts. No candidate satisfies
that test today. Retain zero exports, registrations, dependencies and package
versions. Continue provider-owned contracts and platform services in the
product. Keep the host responsible for authenticated context and DI lifetime.
A platform capability may carry state or depend on adapters. A provider may
publish a policy-sensitive schema. Neither responsibility belongs in Kernel.

## Revalidation

`kernel-candidates.json` supplies the locations, distinct registry labels,
changed file counts, declarations and dispositions. Counts below are distinct
referencing source locations and distinct observer owners. Asterisks count
the first lexical hit in each file for concepts without a unique project
symbol. The remaining rows use resolved references across files. These are
static candidates, including seed and host scope. **Zero independently
maintained contexts are qualified per row.** The actual number of independent
contexts is unknown. A single repo release does not establish multiple
maintenance lifecycles. File history covers 100 first-parent revisions.
A hit on a consumer file cannot establish a change to the specific contract.

| Candidate | Locations / owners | Decision and semantic evidence | Compatibility cost and admission test |
| --- | ---: | --- | --- |
| Identifiers* | 608 / 28 | STANDARD_LIBRARY. Workspace and activation use Guid. ProjectIDE ProjectIdentities.cs enforces a hyphenated UUID and version/variant constraints. UI.Core ContextScope compares strings ordinally. | High conversion cost. Keep domain validators. Run ProjectIdentityBoundaryTests plus malformed, empty, foreign and round-trip fixtures. |
| Result and Result<T> | 3,705 / 26 | MODULE_LOCAL. Two overload families in Common/Result.cs serve Admin and Announcements. Failure can carry a legacy string or a structured detail. BCL exceptions have different flow. | High. A shared package freezes both surfaces. Compare caller branching and all failure overloads before extraction. |
| Errors | 580 / 20 | CONTRACT_ONLY. ApplicationErrorDetail, Web ErrorResponse and ApiErrorEnvelope have different targets, retry, trace and request fields. HTTP status or Exception alone cannot encode exposure policy. | High. Golden JSON for allowed and concealed responses plus Angular error adapter and redaction tests. |
| Domain bases | 276 / 21 | MODULE_LOCAL. Entity, AuditableEntity, SoftDeletableEntity and ITenantEntity express common EF conventions across Workspace and Project. The single inheritance chain supplies no duplicated external implementation. Object cannot guarantee audit stamping. | High. Preserve tracking, query filters, soft deletes, tenant checks and migration snapshots. Do not make persistence conventions a Kernel dependency. |
| Execution context | 231 / 26 | PLATFORM. Admin and Project activation depend on scoped ICurrentUser and ICurrentTenant. ClaimsPrincipal does not prove current grants. The accessor and read port have different mutation rights. | High. Verify tenant switch, lost membership, stale grant and commit races with #3867. Keep host lifetime explicit. |
| Correlation* | 12 / 7 | STANDARD_LIBRARY for local tracing. AuditLogEntry and OutboxEvent carry transport correlation separately. Activity tracing cannot silently replace stored strings or causation. | Low for reuse, high for a wrapper. Require async propagation, missing IDs and no sensitive payload leakage. |
| Versions* | 36 / 10 | MODULE_LOCAL. Project activation requires ExpectedVersion and rejects unknown fields. Forms authoring also uses ExpectedVersionNo. A numeric primitive has no common conflict policy. | High. Test stale, omitted, replayed and concurrent requests. Keep each operation's format and version authority. |
| Events | 48 / 7 | CONTRACT_ONLY. DurableEventEnvelope and ITransactionalOutbox mediate Forms and Messaging. The former serializes actor and version, the latter coordinates a write. JsonElement cannot define either lifecycle. | High. Require prior-reader, redaction, dispatch, duplicate and rollback controls. See Realtime/TaskSemanticRealtimeTests and PostgreSql/OutboxReplayPostgreSqlTests. |
| Registration* | 13 / 3 | REJECTED. Application and Infrastructure use IServiceCollection. ProjectIDE preview uses subprocess arguments. Existing DI registration already owns service lifetimes. | Medium. Avoid a second discovery mechanism. Verify scope validation, startup and preview invocation independently. |
| Clock | 114 / 24 | DEFERRED. IClock has a UTC getter and is used by Admin, Announcement analytics and ProjectIDE. Compare TimeProvider.GetUtcNow with injected doubles first. | Low for an adapter, high for another versioned dependency. Reproduce deterministic expiry, skew and retry with current tests before deciding replacement. |
| Pagination | 393 / 14 | CONTRACT_ONLY. PagedResponse carries totals and page numbers. AqManagementPage, WorkspaceAdmissionPage and FeedbackPage carry different cursors. IReadOnlyList lacks continuation semantics. | Medium. Test final cursor omission, ordering, invalid scope, overflow and concurrent changes. Preserve TaskSubresourcePaginationHostedHttpTests. |

The candidate list adds clock and pagination because repeated use is measured.
The test names identify relevant controls or gaps. They were not executed by
this classifier. No evidence here qualifies a duplicate implementation with
equivalent failure, lifecycle and serialization behavior.

## Options under the same change and dependency criteria

| Option | Potential consumers and dependency effect | Maintenance and disposition |
| --- | --- | --- |
| A. No Kernel | Zero new project links. Existing in-process APIs remain visible through current assemblies. | Lowest release cost. Retain today. Requires active owner review for shared files. |
| B. One minimal package | Moving just the result family could touch up to 26 owner labels. Entity bases would involve up to 21. Overlap prevents summing counts. | One ABI, one SemVer train and reverse consumer tests for each change. Rejected until one invariant qualifies. |
| C. Several small packages | Clock, pagination and context affect 24, 14 and 26 labels respectively. Each package adds a version and transitive combinations. | Highest ongoing release and rollback cost. No independently deployable consumer demonstrated. Reject. |
| D. Provider contracts and platform ports | Keep current project links. Explicit Task, IAM and Realtime protocols narrow migration review. A later independent consumer would justify its own dependency calculation. | Combine with A. Incremental mappings add adapter tests. Owners can evolve schemas independently when verified. |

Counts bound *review exposure* in this snapshot. None predict a precise
assembly-edge saving or a future number of package consumers.

## Admission and review

1. Name an accountable owner, two independently maintained consumers, the
   invariant and negative examples. Document equivalent constraints, failure
   behavior, serialization, lifetime, release history and the measured benefit
   over the BCL or an existing local implementation.
2. Permit BCL dependencies only. Exclude policy, current authority, service
   location, entities dependent on EF conventions, mutable state, database
   and transport adapters, engine binaries, payload evolution and product UI.
3. Supply a reverse dependency graph, consumer tests, migration and tested
   rollback. Adopt one SemVer surface only after approval. Require verified
   compatible additions for minor releases, migration and overlap for breaking
   changes, and retained binary/source/wire fixtures at both versions.
4. Reopen ADR 1 for owner review with each candidate. `validateKernel`
   checks distinct observed consumer claims, dependencies and presence of
   review evidence. It cannot verify semantic equivalence or owner approval.
   #3906 and #3908 remain release gates. No automatic enforcement.
