# Phase III-A · architecture ownership qualification

**Recommendation — retain the modular monolith and use A as a review map.**
Keep 31 stable observer labels, including two composition concerns and four
infrastructure concerns. The count of independently operable contexts remains
unknown. Preserve the shared transaction boundary. Keep production Kernel
empty. Do not extract repositories, publish packages or activate enforcement.

[Reproduce](reproduction.md) · [Ledger](execution-ledger.json) ·
[Independent review](review.md) · [Projection policy](projections.md)

## Evidence and authority

Main started at bfb5a9897. The architecture tools remained in open,
unapproved drafts #3914, #3915 and #3916. They supplied package controls,
backend observation and the registry respectively. The original three
drafts had 32, 36 and 35 successful checks and 12 skipped each at inspection.
The separate Project creation repair #3892 remained open. It does not
qualify activation. Local integration was conflict-free. The ledger records
temporary commits, the graph overlay and the later Main #3898 reconciliation.

The current private specification authority was identified and reviewed at
4a1c25768bfc712a60da74b75de512c42fd3bec8. Domain boundaries, lifecycle,
permission and API matrices, migration planning, Task decisions and the
ProjectIDE decision were checked separately from landed code. Private
requirements are excluded. The production README at the starting pin lacked
a live specification link. No specification change is proposed.

Reuse #818 and #819–#831 for architecture controls, negative fixtures,
cycle review and promotion. #3913 remains pending. Preserve #3230 QE routing
and #3234/#3454 Forms evidence provenance. #3867 and #3869 retain IAM
authority. #3895 is an advisory mapping, #3896 and #3897 are pending runtime
changes. Avoid counting their guards as Main behavior. Keep engineering
data provenance and lifecycle review with the shared migration history,
versioned execution inputs, evidence owners and existing release manifests.
Retain #3850, code-gen and dev-ops#2 for automation, generated contract
experiments, platform evidence and adoption. Keep the ProjectIDE runner
pin separate from product contracts and the read-only preview. No second
policy registry or SDK decision is introduced.

## Original and current observations

The first two captures agree byte for byte on 41,277 observations, 732
unresolved and 19 resolved without a module endpoint. Normalizing the
revision alone recovers the Epic SHA-256. There are 1,666 mapped files,
31 labels, five production assemblies, 828 analyzed C# files and no
reported reconstruction errors or path gaps. Neither project nor assembly
references alone contain a cycle. The combined observation is not a
deployment graph.

On 57de40d78 the raw count is **41,279**. Main #3898 adds two API-to-Forms
type references for the response catalogue and event header and shifts 29
locations by two lines. Reversing precisely these two insertions on the
comparison copy reproduces the original graph digest. No earlier unresolved
or missing-endpoint identity changed. The history window adds an API change.

Joining 18 catalog keys to provider and consumer evidence adds 117 sites
to both runs. Thus the extended G01 changes from 41,394 to **41,396**.
G02 changes from 39,032 to 39,034, G05 from 24,651 to 24,653, and G06
from 34,384 to 34,386. The filename proxy places the new references
outside G04. All other projection site totals and SCC memberships are
unchanged. Every alternative gains the same two cross-label sites.
Reclassification changes their endpoints in B because API joins Host.
No production ownership or schema migration occurred.

## Reconciliation

All 732 prior rows have explicit outcomes. **339 gained static targets**.
These include 144 EF assembly operations, 156 DI requests (26 Angular,
108 internal backend and 22 framework), 28 local anonymous shapes and
11 local functions. API identity does not settle the selected provider.
Roslyn confirmed 301 nameof expressions, retained as invalid call observations.
The remaining 92 are 77 SQL effects, 13 reflective or activation sites
and two open-generic staging sites. No owner is assumed for those effects.
Known external requests previously present in the observer remain external.
G18 includes only in-scope production candidates. Zero unclassified prior rows.

The 19 omissions represent 15 graph edges between build units and four
admission staging references. The latter have declaration ownership in Group
but no registered production mapping. No internal endpoint omission remains
unexplained. Retain them outside the 146 registered staging sites.

## Projection comparison

Counts are sites, including local references. Nodes include the 31 stable labels
and applicable assembly and external vertices. G01 also retains 301 invalid rows.
Rows overlap. SCC traversal uses resolved cross-node edges only. Witnesses
below start at the listed source and close back to it. Full paths, membership,
directions, confidence, category, suggested action, matrices and metrics are
in the per-view JSON and DOT. G17 covers captured fixtures only.

| ID | Scope | Nodes | Sites | Resolved | Unknown | SCCs | Cyclic | Max | Pairs | Peak % |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| G01 | Complete observed | 99 | 41396 | 41003 | 92 | 69 | 1 | 31 | 607 | 7.48 |
| G02 | Production candidates | 97 | 39034 | 38948 | 86 | 67 | 1 | 31 | 597 | 8.12 |
| G03 | Business implementation | 31 | 11751 | 11746 | 5 | 15 | 1 | 17 | 90 | 19.47 |
| G04 | Public surface candidates | 35 | 14381 | 14380 | 1 | 8 | 1 | 28 | 230 | 7.91 |
| G05 | Implementation outside surface | 97 | 24653 | 24568 | 85 | 67 | 1 | 31 | 557 | 8.22 |
| G06 | Compile and assembly | 88 | 34386 | 34386 | 0 | 58 | 1 | 31 | 522 | 9.36 |
| G07 | Potential runtime | 55 | 16434 | 16348 | 86 | 25 | 1 | 31 | 457 | 6.06 |
| G08 | DI and resolution | 44 | 3184 | 3174 | 10 | 15 | 1 | 30 | 269 | 4.74 |
| G09 | Possible reads | 31 | 989 | 915 | 74 | 16 | 1 | 16 | 120 | 10.55 |
| G10 | Possible writes | 31 | 925 | 849 | 76 | 24 | 1 | 8 | 33 | 18.36 |
| G11 | Foreign keys | 31 | 306 | 306 | 0 | 23 | 1 | 9 | 68 | 8.00 |
| G12 | Transaction calls | 33 | 416 | 416 | 0 | 33 | 0 | 1 | 53 | 11.87 |
| G13 | Event signals | 31 | 209 | 209 | 0 | 31 | 0 | 1 | 15 | 31.45 |
| G14 | Frontend features | 46 | 3360 | 3360 | 0 | 31 | 1 | 16 | 187 | 7.67 |
| G15 | Build and packages | 88 | 1229 | 1229 | 0 | 88 | 0 | 1 | 165 | 14.16 |
| G16 | Composition | 44 | 1614 | 1613 | 1 | 44 | 0 | 1 | 55 | 19.38 |
| G17 | Seed and fixtures | 34 | 2061 | 2055 | 6 | 33 | 1 | 2 | 45 | 18.96 |
| G18 | External targets | 94 | 1374 | 1374 | 0 | 94 | 0 | 1 | 186 | 12.66 |

| View | Triage | Representative witness |
| --- | --- | --- |
| G01 | UNRESOLVED | announcement via announcements.facade.ts:4 → api via SecurityOpenApiSchemaTransformer.cs:232 |
| G02 | UNRESOLVED | announcement via announcements.facade.ts:4 → api via SecurityOpenApiSchemaTransformer.cs:232 |
| G03 | INTERNAL_IMPLEMENTATION_COUPLING | artifact via ArtifactEvidenceManifestService.cs:256 → audit via AuditFindingEntities.cs:25 |
| G04 | UNRESOLVED | announcement via IAnnouncementDraftService.cs:7 → shared via IAnnouncementRepository.cs:11 |
| G05 | UNRESOLVED | announcement via AnnouncementRepository.cs:119 → notification via AnnouncementPublisherWorker.cs:92 |
| G06 | UNRESOLVED | announcement via announcements.facade.ts:4 → api via SecurityOpenApiSchemaTransformer.cs:232 |
| G07 | UNRESOLVED | announcement via AnnouncementRepository.cs:119 → notification via AnnouncementPublisherWorker.cs:92 |
| G08 | UNRESOLVED | announcement via AnnouncementAttachmentService.cs:44 → files via FilesController.cs:19 → host via DependencyInjection.cs:110 |
| G09 | INTENTIONAL_SHARED_INFRASTRUCTURE | announcement via AnnouncementReadScope.cs:51 → workspace via WorkspaceDashboardQuery.cs:190 |
| G10 | UNRESOLVED | artifact via DbArtifactReportRefinementService.cs:175 → project via ProjectRepository.cs:657 → task via TaskDeadlineDigestRepository.cs:1088 → audit via DbAuditFindingsService.cs:424 |
| G11 | VALID_REFERENTIAL_INTEGRITY | auth via AppDbContext.cs:419 → tenant via AppDbContext.cs:419 |
| G14 | UNRESOLVED | announcement via announcement-multi-audience-editor.component.ts:13 → design via coglatas-adapter-shells.components.ts:2 → client via app.routes.ts:282 |
| G17 | INTENTIONAL_SHARED_INFRASTRUCTURE | iam via SecurityCiFixtureSeed.cs:612 → persistence via AppDbContextSeed.cs:331 |

### Interpreting cycles

On the prior resolved cross-owner graph, removing Host alone removed 2,254
sites and left a largest SCC of 29. Removing Persistence alone removed
1,992 and left 29. Removing Shared alone removed 13,478 and left 30.
Removing seed links, DI, staging, FKs, authorization call hints, Shared
entity references or public-surface hints individually left 31. Removing
Host, Persistence, Shared, seed and DI together removed 17,602 and left
25. The ablations overlap. DI and surface predicates use the production
scope indicated in the policy.

The business component still connects Artifact, Audit, Auth, Calendar,
Feedback, Files, Forms, Group, IAM, Integration, Messaging, Notification,
Planning, Project, Task, Tenant and Workspace. ArtifactEvidenceManifestService
consumes an audit type while AuditFindingEntities refers to Artifact.
Review the finding contract and linked entity separately before inverting
a dependency. The component spans model, injection and call evidence.
Neither domain violations nor one transaction across 17 areas follow.

G01, G02 and G06 include both Angular client imports and provider schema
types in API. A path through that label may cross languages without a
runtime callback. G04 joins interfaces sharing files, while G05 and G07
also include the notification-owned announcement worker and data references.
G08 includes composition and constructor parameter candidates. Verify
registration lifetimes and move declaration ownership before making a rule.
G09 reflects mutual dashboard and scope reads. G10 adds mutation to
staging and includes eight owners. Compare the narrower five-owner staging
component below. G11 reflects real referential obligations. G14 includes
route and erased import cycles, G17 includes fixture population. None
justifies removing integrity or declaring every SCC a defect.

## Responsibilities and alternatives

The table uses the observed production candidate assignment. Consumers
are distinct incoming module neighbors. FK and write counts are incident
cross-owner sites on either side, so do not sum the columns. The machine
assessment joins declarations, service and event IDs, paths, assemblies,
namespaces, transaction and authority requirements, test leads, co-change
and proposal trade-offs. Classification is proposed. File-level selectors
cannot resolve every member in a mixed file.

| ID | Decision | Paths | Consumers | FKs | Writes | Proposal |
| --- | --- | --- | --- | --- | --- | --- |
| workspace | REFINE | 70 | 26 | 29 | 8 | Split adapter attribution by declaring repository and retain workspace admission review |
| group | REFINE | 19 | 16 | 13 | 3 | Distinguish roster operations from candidate workspace admission commands until registration |
| tenant | REFINE | 28 | 24 | 9 | 2 | Review restricted export grants with Student while keeping generic job orchestration |
| auth | RETAIN | 77 | 26 | 77 | 2 | Keep principal lifecycle distinct from IAM decisions |
| iam | REFINE | 91 | 17 | 3 | 3 | Bind administration settings by purpose and reuse #3869 operation bindings |
| project | REFINE | 66 | 22 | 31 | 23 | Isolate project coordination from task repository methods and reattribute ResearchPlan declarations |
| task | REFINE | 71 | 16 | 32 | 21 | Name Task-owned staging ports behind current coordinator before splitting execution |
| projectide | REFINE | 23 | 2 | 1 | 0 | Separate persisted decision evidence from local preview integration under one review owner |
| planning | REFINE | 5 | 4 | 8 | 3 | Review ResearchPlanService and revision stores together with the planning read surface |
| forms | RETAIN | 264 | 13 | 26 | 2 | Maintain one version boundary across published headers and schema |
| feedback | RETAIN | 94 | 6 | 24 | 0 | Keep field visibility and export grant lifecycle together |
| messaging | REFINE | 95 | 16 | 19 | 6 | Attribute channel repositories here while preserving DM isolation |
| files | RETAIN | 79 | 15 | 19 | 2 | Keep byte compensation under Files and require parent policy callbacks |
| notification | RETAIN | 23 | 10 | 3 | 0 | Keep deduplication and opening policy together |
| calendar | RETAIN | 9 | 7 | 21 | 0 | Keep event schedule distinct from linked survey rules |
| search | INFRASTRUCTURE_ONLY | 4 | 3 | 0 | 0 | Keep search behind a query port until freshness and visibility can be proven |
| audit | REFINE | 32 | 9 | 7 | 7 | Separate append port from finding workflow and security event stewardship |
| integration | DEFER | 6 | 8 | 2 | 1 | Resolve API token stewardship with Auth before proposing lifecycle separation |
| announcement | RETAIN | 61 | 7 | 9 | 1 | Keep scheduled and manual publishing under the same audience semantics |
| student | REFINE | 12 | 3 | 1 | 1 | Review ExportPackageGrant issuance with Tenant and require durable allow evidence |
| artifact | RETAIN | 28 | 15 | 10 | 1 | Use an explicit append operation at the project boundary |
| realtime | REFINE | 21 | 18 | 0 | 0 | Delegate durable enqueue and replay obligations to Outbox |
| interaction | REFINE | 3 | 1 | 0 | 0 | Trial descriptors alone and keep journal coordinator in the integration transaction |
| shell | RETAIN | 19 | 2 | 4 | 0 | Keep persisted panel definitions distinct from client boot |
| design | INFRASTRUCTURE_ONLY | 59 | 12 | 0 | 0 | Keep renderer dependencies behind explicit adapters |
| client | COMPOSITION_ONLY | 38 | 12 | 0 | 0 | Review local draft adapters separately from route composition |
| api | REFINE | 10 | 17 | 0 | 0 | Separate provider schema from client error adapters without changing wire shape |
| outbox | INFRASTRUCTURE_ONLY | 2 | 3 | 0 | 0 | Include transactional enqueue and replay ports currently grouped with Realtime |
| shared | SPLIT | 75 | 27 | 0 | 0 | Split by semantic provider or consuming port and retain ambiguous declarations pending review |
| persistence | INFRASTRUCTURE_ONLY | 224 | 25 | 2 | 4 | Keep physical migration authority central and review settings separately |
| host | COMPOSITION_ONLY | 58 | 21 | 0 | 0 | Keep composition explicit and separate fixture-only endpoints |

### Mapping sensitivity

Crossings use resolved G02 module directions only. The FK and non-seed staging subsets preserve the original counting rules. Original means the original map on the updated observations.

| Scenario | Labels | Production crossings | Pairs | Peak % | Max SCC | EF crossings | Non-seed writes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| original | 31 | 20449 | 403 | 8.68 | 31 | 175 | 45 |
| A | 31 | 20397 | 405 | 8.32 | 31 | 175 | 32 |
| B | 23 | 19258 | 248 | 15.97 | 23 | 150 | 13 |
| C | 34 | 20451 | 423 | 8.30 | 32 | 177 | 32 |

### Decision

A preserves all 31 measurement labels and moves responsibility toward
providers. Treat Group and Channel repositories by declaring class,
ResearchPlan by feature, settings as IAM administration and restricted
grants as Student proposals. Eleven adapter crossings and two table-owner
crossings become local. None of the 45 original sites disappears from
the ledger. Use the eight named merger pairs in modules.mjs for B.
C separates Task execution, local preview tooling and journal coordination
from A. The executable mapping intentionally leaves mixed interface files
in place. The C execution projection is a sensitivity bound, not a new team.

| Criterion | A · refine | B · consolidate | C · finer |
| --- | --- | --- | --- |
| Cohesion and vocabulary | Preserves separate parent, task and policy meanings | Merges related lifecycles but conflates entitlement and identity | Clear execution vocabulary, weak independent preview lifecycle |
| Coupling and data | Preserves current FK semantics, exposes mixed adapters | Hides some crossings, concentrates dependencies | Two extra crossings make execution provenance more visible |
| Transactions | Retains Project activation and workflow coordination | Fewer crossings without eliminating shared commit | Requires explicit journal and execution coordination |
| Public API and testing | Existing wire contracts, qualify one facade at a time | Larger consumer regression perimeter | Additional contract, runner and replay fixtures |
| Change and operations | Low relocation risk, same release authority | Larger review scope, no independent operating gain | Independent support, versioning and rollback unproven |

The 100 first-parent window has sparse feature activity. File counts and
co-change are supplied for review. There is too little independent release
history to infer a packaging benefit. A best preserves current invariants
while making the next owner decisions reviewable. Keep Interaction descriptors
as a possible in-process rehearsal only. One incoming and one outgoing
internal owner still span UI.Core and Infrastructure. Keep journal commits
in place. Defer repository placement and independent deployment.

## Data ownership

See [relationship and staging classifications](https://github.com/Coglatate/Coglatas/pull/3930)
and [transaction obligations](https://github.com/Coglatate/Coglatas/blob/c4674c0e8eb9cf25e15d158d97e034a481cffd47/architecture/phase3/data/transaction-obligations.md).
The EF model has 147 mappings, 306 keys, 175 crossings and three cascades.
Keep 58 unchanged and 117 with explicit cross-owner contracts. Of the
175, 137 restrict and 38 set null. Thirty-two include tenant keys, while
29 have tenant isolation as the primary role. Verify scope independently.
Identity suspension, membership changes and history retention require
explicit lifecycle review even for a valid FK.

Disposable PostgreSQL 18.7 applied all 122 registered migrations with
no pending EF model changes. The catalog contained **318** FKs and **five**
cascades. Ordered columns, referenced keys, nullability and delete behavior
matched for 297. Nine signatures were model-only and 21 catalog-only,
with no changed action or nullability among common identities. The two
extra cascades belong to announcement engagement and the UI journal.
Keep the deferred ResearchPlan constraint. The [review](review.md) traces
all differences to migration groups. This is a physical drift review,
not a deployed catalog claim. Candidate comparisons use the 306 model
relationships and do not silently assign SQL-only tables.

Of 146 staging sites, 101 end in Seed.cs. The other 45 touch 31 tables and
yield 44 unique diagnostics, compared to 124 overall. Ten sites indicate
transaction coordination, five audit, one infrastructure, twelve assignment
corrections, sixteen legacy crossings and one unresolved grant. The five-owner
cycle joins Audit, IAM, Persistence, Project and Task. Only Project and Task
remain cyclic under A's narrower staging correction. Keep them coordinated.
Do not infer unauthorized behavior or approved grants from static ownership.

Retain a single migration sequence. The business command controls permission,
the adapter stages rows and the transaction coordinator controls commit.
Phase III-B must exercise both revocation orders for Project activation,
membership removal, competing versions, stale tracked grants, retry, audit
and Outbox failure with fresh PostgreSQL readers. Creation evidence from
#3892 cannot authorize activation. Verify restricted grant and build audits
through disposal under #3932.

## Kernel and contracts

The [proposed ADR](https://github.com/Coglatate/Coglatas/blob/6cbe1ea74302ea4f3d5e0d820d5c65994bc8eb74/architecture/phase3/contracts/kernel-adr.md)
checks eleven candidate groups. No independently maintained shared invariant
is qualified. Keep BCL primitives, context and transport in their current
layers and event semantics with publishers. No production package.

The [contract proposals](https://github.com/Coglatate/Coglatas/pull/3929)
cover 2,214 CLR declarations, 647 named Angular types, 18 event keys and one
engine adapter. These 2,880 rows include implementation candidates. Among
210 declarations on 75 Shared paths, propose 116 provider, 34 consumer
and 31 platform placements. Defer 29. Preserve identity of mixed bases
and the application unit of work. Approve changes per provider after
source and binary consumer builds, wire fixtures for omitted and null,
enum evolution, error and pagination shape, serialization, event parity,
Angular behavior and engine protocol checks. No production SDK selection
or independent Avalonia compatibility is established. The workflow-change
key still lacks a verified producer.

## Review and decision gates

Three P1 findings were corrected and rechecked. The [review](review.md)
documents the evidence. No outstanding in-scope P0 or P1 was reported
for the advisory change. Unknown runtime effects, restricted export audit
durability, domain approvals and the catalog delta remain decision gates.
Obtain sign-off on proposed stewards, API and event providers, retention
and permitted writers. Phase III-C requires the Phase III-B proof, a
consumer-tested in-process slice, compatibility and recovery results and
a separate decision on lifecycle, ownership and support. Keep extraction
and migration issues open.

## Verification and performance

The [execution ledger](execution-ledger.json) binds draft heads, the
local merge order, status and timings. The following independent increments
were exercised in combination on Main 57de40d78 with clean product inputs.
The original checkout retained its existing changes.

| Draft | Scope | Successful hosted checks | Skipped |
| --- | --- | ---: | ---: |
| [#3924](https://github.com/Coglatate/Coglatas/pull/3924) | Compiler sidecar and physical model, based on #3915 | 25 | 9 |
| [#3929](https://github.com/Coglatate/Coglatas/pull/3929) | Contract map and ADR, based on #3916 | 27 | 10 |
| [#3930](https://github.com/Coglatate/Coglatas/pull/3930) | Data and operation review, based on #3916 | 27 | 10 |
| [#3931](https://github.com/Coglatate/Coglatas/pull/3931) | Inventory, evidence, projections and scenarios, based on #3916 | 27 | 10 |

These are check snapshots at the submitted SHAs. No skip receives passing
credit. The integrated runs are local. Each draft is reversible by reverting
its tooling commits in reverse dependency order. #3926 is superseded after a
scanner finding on the name of an inventory digest. #3930 retained the
same digest and passed the gate without exemptions.

- Locked capture, enriched tool and updated product builds succeeded.
  The final 39 architecture tests passed with no skips. Counts include
  19 prior controls, 9 graph and evidence, 6 data and 5 contracts. Existing
  differential coverage checks 512 three-vertex digraphs, and the new
  suite permutes 64 cross-node graphs for all 18 views. Deliberate
  misattribution, semantic drift, unauthorized writes and centralization
  fail the relevant validations. Two current replays matched all 48 exports.
- Native PostgreSQL on the initial product pin executed 21 tests, 21 passed,
  none skipped. Both disposable clusters were stopped. The Main delta changes
  OpenAPI reference and test sources only. No live system or production
  database was accessed. Full browser and full native product suites were
  outside the local observation runs. Hosted check identities are distinct.
- Original cold product capture took 449.212 s, cold analyzer build/run
  410.049 s and warm analyzer 218.684 s. Graph generation took 42.011 s
  and 29.871 s internally, peak RSS 293,332 and 289,724 KiB. Updated
  incremental build took 108.795 s, analyzer 97.699 s, observer 91.467 s
  and classification of physical data 1.762 s. The final graph CLI measured
  validation and resolution 1.646 s, projection 0.701 s, total 3.251 s
  and peak RSS 360,964 KiB. Repeat under contention measured 32.623 s,
  34.362 s, 83.139 s and 245,976 KiB respectively. These are process
  observations. No aggregate child-process peak or hardware assurance
  claim is made. Full replay exceeds the one-minute goal. Keep expensive
  capture separate from fixtures. Reuse captured evidence per revision.
- The separate #3914 offline npm consumer rehearsal hit the 30 s child
  timeout during pack. Retain failed runs in the ledger. See #3899 for
  subsequent evidence and independent release gates. A failure here cannot
  be counted as successful compatibility qualification.

**Verdicts.** PASS for original inventory reconciliation and reproducible
projections. CONDITIONAL_PASS for the proposed owner map, EF classification,
Kernel and contract design. PARTIAL for runtime write qualification,
compatibility and overall readiness. BLOCKED for physical extraction.
