# Contract placement and migration proposal

Refs #3899, #3902, #3903, #3904, #3906, #3909. Design **CONDITIONAL_PASS**.
Runtime compatibility **PARTIAL**. [Kernel decision](kernel-adr.md).
Product `bfb5a9897da16db04795b6c7b6684aa413d977d6` remains unchanged.
A declaration can be visible to a compiler while its semantics are private.
The following projection supplies review candidates. It confers no access,
API stability, packaging rights or SDK selection.

## Reproduction

Run at the product root with the locked frontend TypeScript. The observer
directory must contain a complete combined #3915 and #3916 capture, including
stewardship and the referenced revision in local Git history. See the
[observer instructions](../../README.md). Use trusted local evidence and
an empty destination outside Git. Fixtures run independently with Node.

```sh
node --test tests/architecture/contracts.test.mjs
node tools/architecture/phase3/contracts.mjs ../backend-evidence ../qualified
```

Set `CK_PROFILE=1` for elapsed milliseconds and process peak RSS in KiB on
stderr. Re-run into a second destination and compare all five JSON files.
The projection reuses modules.json and resolved edges. No second authority
registry or production gate is installed.

| Generated export | Evidence and limitations |
| --- | --- |
| contract-inventory.json | Roslyn publicTypes joined to C# declarations by assembly, namespace, containing name and normalized generics. Includes public members of non-public containers at the type level, implementation classes and 147 EF model entities as controls. Public methods and anonymous bodies need separate operation review. Missing declaration or unexplained multi-file match fails. Partial detection is lexical. |
| contract-ownership.json | Proposal keyed by fixed assembly and symbol, TS source path and export, event name or runner format. File ownership is retained. A rename requires an explicit old-to-new mapping. Preserve baseline modelOwner. The data review proposes IAM for SystemSetting and Student for ExportPackageGrant. Other model types retain EF stewardship proposals. |
| contract-migration-map.json | Source and proposed relative logical location, existing provider and consumer candidates, wave, dependency impact, mechanism, tests, risk and readiness. Source remains in place for data. DEFER carries no destination. Missing publisher blocks readiness even where semantic responsibility is proposed. |
| kernel-candidates.json | Distinct consumer labels and source locations, changed files, candidate disposition and independent qualification count. See ADR for evidence boundaries. |
| contract-summary.json | Cardinalities, shared destinations and differences between event catalogs. |

Evidence granularity matters. CLR references require the exact symbol prefix,
matching declaration path and a resolved observer edge. Implementations add
provider candidates. For TS we parse direct exported interfaces, type aliases
and enums with the pinned compiler and join named imports to observer targets.
Re-exports, inferred values, template uses, external clients, dynamic calls
and in-file references can be absent. The engine entry points at the preview
adapter and its separately maintained runner. Event evidence uses literal
names and reviewed Forms aliases in known publisher files. Other occurrences
are potential readers, including validators. No delivery inference follows.

`directFileDependencies` and `reachableFileOwners` follow internal resolved
file edges, including other declarations co-located with a type. They
overapproximate dependencies of a single type. `changesInWindow` aligns
positionally with `paths` and uses observer history. `testNameHits` are
language-scoped source token hits or the explicit preview fixture. A name
collision is a duplication lead only. A hit is neither a test result nor
proof of equivalence. Unknown wire exposure, consumer intent and missing
producer evidence require review before migration.

## Measured result

| Inventory | Count | Interpretation |
| --- | ---: | --- |
| Roslyn declared public types | 2,214 | Broad upper-bound inventory across five assemblies, including implementation controls |
| Angular named type exports | 647 | Handwritten client surface candidates. No generated production SDK identified in scanned paths |
| Named durable event keys | 18 | 18 backend names match the Angular union. Name equality leaves payload and delivery parity open |
| Preview protocol | 1 | Python adapter consuming the pinned external execution runner |
| Total rows | 2,880 | 2,608 retain source boundary, 166 provider, 42 platform, 35 consumer, 29 deferred |

The 75 Shared source paths contain 210 declared public types. Split by
semantic owner, retaining existing source during review. Of 181 proposed
placements across 23 registry labels, 116 follow the provider, 34 the
consuming application port and 31 platform capabilities. Hold 29 cases.
No standalone Shared package is justified. Current path registration remains
available for baseline comparisons.

| Source or group | Proposed owner and evidence | Consumer impact and required review |
| --- | --- | --- |
| Common/Interfaces/IAuthRepositories.cs | Auth owns user, invite and session semantics. Task owns ITaskCommandUnitOfWork and save outcomes. Keep IUnitOfWork in Application. Defer its ownership and the four Domain base abstractions. Keep IdempotencyRecord and its configuration in place. | Keep transaction scope intact. Task conflict codes and losing-request tracking require TaskV1CoreConcurrencyPostgreSqlTests and notification atomicity checks. |
| IOrganizationRepositories.cs and IProjectRepository.cs | Workspace and Group coordinate different membership rules. Messaging defines the Channel port. Project keeps the broad repository until Task read rows and activity views can use a narrower projection. | IProjectRepository has 281 distinct source locations. Preserve current-authorization callbacks, tenant filtering, legacy callers and transaction ownership. IResearchPlanRepository remains deferred across Project, Task and Planning. |
| SystemEntities.cs, CoreEnums.cs and other enum files | Use per-entity stewardship, including Files, Audit, IAM, Shell and Outbox. Task stage/status, Project state and Forms submission enums follow their state machines. | Keep tracked entities, foreign keys, migration history and ordinals stable. MembershipStatus, DataClassification and ambiguous cross-domain enums await lifecycle review. |
| Application/Common, Web/Models and Angular core/api | Keep Result local. Assign HTTP-facing error and page representation review to API, with each use case retaining interpretation. IAM reviews concealment. IClock and shared idempotency remain held. | Preserve Result.Failure string and structured forms, ApiErrorEnvelope request/trace fields, ErrorResponse and legacy error bodies. Test redaction and 403/404 behavior before any mapper change. |
| RealtimeContracts.cs, TransactionalOutbox.cs and Angular realtime.models.ts | Realtime owns transport envelope. Outbox owns durable enqueue/retry ports. Payload meaning follows each publisher. Task, Project, Files and Announcement invalidations can be emitted via BusinessInvalidationPublisher. | Preserve atomic enqueue and dispatch-time authorization. Projects.TaskWorkflowChanged.v1 has catalog, dispatcher and test references but no verified publisher in the inspected sites. Require a trace or explicit retirement review. Never infer active production from a catalog entry. |
| ProjectIDE identities and execution preview | Domain validators remain local. Product integration owns the adapter. The runner retains protocol validation and engine execution. | Keep projectide-execution/1, UTF-8 spans, exit codes, version rejection and redacted diagnostics. The runner is pinned in [preview instructions](../../../tools/projectide-preview/README.md). No direct in-tree Rust binding or live cross-language qualification established. |
| InteractionModel.cs | Keep QueryDescriptor, RendererId and ActionContractId as first rehearsal candidates. Leave scope, permit checks and journal coordination in process. | Verify an isolated caller and rollback, including stale generations. No standalone consumer proven. |

## Alternatives and compatibility gates

| Strategy | Change cost and evidence | Disposition |
| --- | --- | --- |
| A. Current Shared location | Zero immediate edits. Mixed files couple unrelated API and data reviews. | Retain during transition. Split by semantics before packaging. |
| B. Provider types | Localizes invariants but requires old caller mapping and overlap. | Default for DTOs, request/response shapes, domain IDs and named event payloads. |
| C. Consumer ports | Smaller integration surface at the cost of adapters. | Use for repository and modification capabilities. Keep infrastructure implementation private. |
| D. Local types with explicit mapping | Adds tests at each conversion. | Use where semantics differ, such as UI state, retries and version checks. |
| E. Versioned schemas | Requires compatibility windows, provenance and rollback. | Evaluate for independently released engine/event consumers only. |
| F. Generated SDK | Reduces duplicate shape entry but may lose intent. | Experiment behind handwritten facades and approved dependency gates. No generator selected. |
| G. Shared primitives | Adds binary and transitive release burden. | Defer under ADR 1. |

1. **Source and binary.** A namespace move breaks imports. An assembly
   change can break compiled callers even if source recompiles. Preserve
   the old public type or compatible forwarding surface until both old
   binaries and recompiled consumers pass. Diff generic constraints,
   nullability, member names and defaults. Reuse #3914 fixtures plus
   real consumer restores, downgrade and rollback evidence.
2. **Wire and identity.** Compare operation IDs, media types, status,
   request metadata, enum spellings and ordinals, missing, explicit null,
   empty, populated and invalid bodies. Keep UUID validation local. Check
   64-bit values against JavaScript precision and preserve string IDs.
   TaskSubresourceDtos.cs has presence-aware OptionalString and OptionalInt64.
   Workspace PATCH requires its own binding matrix. The [metadata draft](https://github.com/Coglatate/Coglatas/pull/3865)
   at `959eaac3d` and [SDK pilot](https://github.com/Coglatate/Coglatas/pull/3866)
   at `ea3866448` remain pending. The latter documents a 12-operation
   experiment where raw Task generation collapsed omission and null. Reuse
   its negative control and #804 approval process. Keep business mutation,
   validation and authorization in the existing application.
3. **Paging and errors.** Preserve totals in PagedResponse, Workspace
   cursor scope and the omitted final FeedbackPage.NextCursor. Compare
   empty/last pages, sort stability and invalid cursors. Exercise legacy
   string failures, structured retry details, concealed resources and
   unparseable errors through Angular adapters.
4. **Events.** Replay v1 fixtures across current and proposed readers,
   including duplicate, reordered, malformed and unknown payloads. Keep
   the actor, route, correlation, optional version and schema intact.
   Require atomic business write and Outbox effects, redaction, revocation
   checks and rollback under #3904. No asynchronous change to invariants.
5. **Consumers.** Reuse the [AV-MIG boundary](../../../docs/migration/avalonia/backend-contract-boundary.md)
   and its 25-operation sentinel inventory, SignalR signature checks,
   OpenAPI export and #3869 capability bindings. Keep Angular mapping
   and server policy separately tested. No live Avalonia consumer parity
   established. Require pinned runner success, diagnostic and failure
   replay for the engine adapter. Review private requirements with owners
   separately. No new normative registry or private source is published.

## Migration waves and rollback

Wave 0 records owners and freezes wire and binary baselines. Wave 1 rehearses
Interaction descriptors in an isolated consumer. Wave 2 narrows application
ports after IAM and transaction tests. Wave 3 overlaps old and new DTO and
enum adapters with source, binary and wire checks. Wave 4 qualifies payload
and engine schemas only after a second consumer needs independent release.
At each wave retain the prior contract and execution path, switch only after
consumer review, revert the adapter and replay the same compatibility corpus
on failure. Physical extraction and deployment require separate authorization.

## Verification

Two runs over local integrated input `72c470035ae706e1e618b323934888c3e3af0878`
produced byte-identical copies of all five exports. The history window excluded
zero large changes. First run 12,759 ms and 363,836 KiB peak RSS. Repeat
10,737 ms and 366,244 KiB. These are local process observations with a
shared OS cache. Five Node fixtures passed, zero skipped. The checks cover
mixed ownership, two reviewed data overrides, deliberate centralization, event name parity, storage
separation and Kernel admission controls. The machine-readable summary SHA-256
at this specific revision is
`93f3aad9f7fd3d813796be391c836ba9604af058ea30e789eef420a745891f6f`.
A different integration commit changes revision and history fields. No
production API, package, binary or database was changed or exercised here.
