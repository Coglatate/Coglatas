# Evidence and cutover gates • PROPOSED

Replayed #3915 at b8701883e0bb757ec8196e7c8e2b1607efbefc6c with observer
15be0aed2efd186d52879d5100aa9c8ab8a9288b on unchanged product
bfb5a9897da16db04795b6c7b6684aa413d977d6. Reproduce per README.
In a detached checkout of the backend revision overlay the two JSON
inputs and top-level observer scripts from the observer revision. Preserve
backend/stewardship.mjs. Keep both heads in evidence.

## LANDED inputs and EXPERIMENTAL measurement

Coglatas.slnx joins five src projects, two test projects and three tools.
Angular builds separately into the hosted Web product. PostgreSQL, file
storage and hosted workers remain one operational consistency review.
Do not infer worker independence from DI. The diagnostics hook outside
the solution, developer tooling and inactive frontend are distinct inputs.
#3894 provides a local preview against projectide-engine-intergration
21b942a027c9a6760c5215a7f799da76fea0cace4385f0640640dfb065dd073e.
The compiler, scheduler and simulator are outside the production build.
#3892, #3895, #3896 and #3897 are pending. Reconcile operation decisions
with #3867 before any reclassification. Keep #3850 and #3230 as automation
and QE owners. dev-ops#2 Phase IV-C at 39a4be36db5e0d680a1df2cde227fa8ddba27be9083b1ee691953d8d8945bb9c
distinguishes landed platform sources from unapproved consumer adoption.
Keep the existing evidence profile closed. Do not overload it with replay inputs.

31 proposed contexts, 1,666 tracked inputs, zero path gaps. 37,980 backend
and 3,297 frontend edges. 732 unresolved (706 backend), 19 resolved without
a module endpoint including assembly/project files and unregistered writes.
Five reconstructed assemblies, 828 analyzed C# files, zero compiler errors
after adding the generated regex context. Capture took 32.80 s, tool build
24.24 s and backend analysis 58.54 s (sampled peak working set 325,873,664
bytes). Observer took 14.433 s, peak RSS 481,268 KiB. A cold full sequence
exceeds the one-minute target. Run full evidence separately from fast fixtures.

| Projection | Typed directions | Cyclic components | Interpretation |
| --- | ---: | ---: | --- |
| Project / assembly | 8 / 7 | 0 / 0 | Keep the actual UI.Core dependency. |
| Namespace | 1134 | 3 | 26 application namespaces, two persistence namespaces and four Web namespaces. Review shared repository contracts first. |
| Combined / potential runtime | 1292 / 757 | 1 / 1 | All 31 in each. Mixed host, client and aggregate files overstate coupling. |
| Data / FK / direct staging | 136 / 68 / 42 | 1 / 1 / 1 | 16, nine and seven participants respectively. Require table-level review. |
| Event / transaction | 13 / 34 | 0 / 0 | Incomplete dispatch and transaction reach. No independence claim. |

Representative direction witnesses are in views.json per component.
Announcement client imports API at announcements.facade.ts:4 and Web
SecurityOpenApiSchemaTransformer.cs:221 refers back to announcement
types. Separate HTTP metadata ownership from client adapters before
proposing dependency inversion (#3901). In the write view
AnnouncementDistributionStore.cs:244 → Audit, DbAuditLogger.cs:150 →
IAM and SecurityCiAuthorizationMatrixSeed.cs:318 → Announcement include
fixture seeding. Classify seeded vs live writers before extracting any
store (#3904). Never change consistency to break such a cycle. EF has
147 mappings, 306 foreign keys, 175 crossing proposed owners and three
cascades. 103 tables show direct staging. Confirm approved readers/writers,
key ownership, audit and retention with owners. Keep one migration chain.
Then trial controlled ports, per-module persistence and only later migration
ownership. Physical separation is blocked.

## Readiness order for investigation

Raw fan-in/out, proposed tables, resolved foreign staging sites and
entry-point plus contract **file hints** below. Public type counts are
assembly-level only (Domain 366, Application 1289, UI.Core 44,
Infrastructure 302, Web 213). Use compilations.json to review exports.
All share the combined SCC. No numeric score. Treat unknown commit order,
unproven recovery and unapproved policy as vetoes. Then prefer few outgoing
edges and no persistence. Weighting consumer count more heavily favors
ProjectIDE over Planning, but its external engine and security seams keep
it behind Interaction. The 100 first-parent commits since and including
60e2415877f35f0ee393b04266c5d57d2dc1644a touched just 15 mapped paths.
Auth/shared and Forms/Workspace each co-changed once. Zero exclusions by
size. This sample cannot establish long-term maintainership or release cost.

| Candidate | In / out | Tables / writes / file hints | Decision |
| --- | --- | --- | --- |
| Interaction | 1 / 1 | 0 / 0 / 0 | LOGICALLY_ISOLATE first. Existing assembly and focused tests. Keep journal in Infrastructure. |
| ProjectIDE | 2 / 6 | 2 / 0 / 4 | PACKAGE_CANDIDATE only for source codec after compatibility review. Keep evaluation local. |
| Planning | 5 / 9 | 3 / 0 / 3 | RETAIN_IN_PLACE pending scope and projection review. |
| Shared contracts | 27 / 18 | 0 / 0 / 42 | MERGE_WITH_RELATED_MODULE by consumer semantics. No general Kernel. |
| IAM contracts | 18 / 21 | 2 / 20 / 12 | DEFER until #3869 and #3874. Includes seed paths. |
| Outbox abstraction | 3 / 4 | 1 / 0 / 0 | RETAIN_IN_PLACE. Commit-coupled even with low fan-out. |
| Host | 21 / 28 | 0 / 4 / 1 | RETAIN_IN_PLACE as integration authority. |
| Persistence | 25 / 21 | 2 / 82 / 0 | RETAIN_IN_PLACE. Shared infrastructure and seeding distort totals. |
| Kernel | unavailable | unavailable | DEFER. No verified shared invariant or implementation. |

### Reversible waves, all blocked for physical movement

1. #3909 isolate a read-only interaction descriptor lookup behind the
   existing public UI.Core contract. First characterize allowed, unknown,
   read-only and stale actions in InteractionStateTransitionEngineTests and
   the journal's PostgreSQL tests. Confirm all consumers via symbols. Move
   private lookup knowledge behind that contract only, keep composition and
   journal transaction unchanged, build independently then run ArchUnitNET,
   full product and Angular regression. Trial reverting the adapter and compare
   decisions, stored revisions, audit and outbox. Any difference stops work.
2. #3910 compare against Planning and the empty Kernel. Only after readiness
   review rehearse a synthetic standalone consumer from a clean directory.
   Verify history mappings, pinned restore, license, SBOM, test parity and
   fallback to the in-tree reference. No hosted repository without owner consent.
3. #3911 consider codec then consumer contracts in dependency order. Keep
   IAM, activation, workflow and shared writes together. Assign named source,
   access, issue and release owners, preserve read-only links, mirror regression
   evidence, maintain backwards migration order and pin the last recoverable
   manifest. Restore that manifest and old wiring in rehearsal. Require owner
   go/no-go per wave. Retain Coglatas as assembly and release authority.
   Separate repository, package, process, database and deployment decisions.
