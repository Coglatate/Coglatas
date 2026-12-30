# Projection policy and evidence contract

This is an advisory overlay on #3916. The executable policy lives in
[projections.mjs](../../tools/architecture/phase3/projections.mjs).
Do not use a zero-cycle requirement across views. Raw evidence is pinned,
including duplicated observations. Changes stop replay before interpretation.

## Identity and scope

Use #3915 and #3916 with #3924 to reproduce the original observation stream.
The digest in qualify.mjs checks every row against the Epic, substituting
only the original revision on the initial replay. For Main #3898, source-delta.json records two added type references and displaced locations. The comparison reverses only these edits before checking the historical digest. The canonical stream carries the actual revision,
scope, path, confidence, type, status and evidence. SHA-256 over source,
location, type, target, detail and scope plus a zero-based occurrence
disambiguates coincident sites. Moving a line requires a new reconciliation.

For a fresh qualification after changes to `main`, rebuild the compiler and
observer inputs in a clean integration checkout. Run the same qualifier with
`--current` before the input and output directory arguments. The current mode
records the source revision, analyzer tree, Node version and input digests in
`source-delta.json`. It validates the current capture and reruns every
projection. The default command still requires the historical digest and the
reviewed #3898 delta. Current mode supplies no historical equivalence claim.
The historical observer deduplicated several backend observations at line
granularity. The new stream cannot recover occurrences it never captured.

The compiler sidecar qualifies static operations separately from runtime
effects. Local functions and anonymous types have local evidence. A nameof
operation is retained as invalid runtime evidence. External transaction APIs
identify their defining assemblies. A dependency on an assembly is not
a grant to use its implementation. Resolve service requests to declarations
to a known declaration or an explicitly reviewed Microsoft framework type. Two non-generic typeof sites require exact source evidence. The method provider can differ
from the requested type's assembly. Runtime selection, open generics,
typeof arguments and reflection remain incomplete. SQL calls are both possible
reads and possible writes. They supply no inferred table or commit.
Local Angular names use the locked TypeScript AST and a unique per-line
inject call with a same-file top-level declaration. Scope shadowing, provider
substitution and reachability require review. No module is inferred for a
computed token.

The 15 project and assembly omissions use assembly vertices, keeping the
five actual build units separate from semantic ownership. Four Workspace
admission writes resolve to the declaration owner Group within an unregistered
candidate model. They have no physical table in this EF capture. Exclude
them from registered staging counts. Keep both unresolved generic T writes.

The additional event edges point from provider and consumer evidence to
the key catalog. They describe references to an event key. A union member,
serializer or resolver is insufficient proof of delivery or of a subscription.
The catalog stays with Realtime for measurement. See contract proposals
for semantic providers. The 92 original event signals remain identifiable.
Generated metadata enters compiler context, generated callers under obj
and migration code are excluded upstream. Test coverage is limited to
captured source including fixtures, with no full test-project or deployment
manifest graph. No observation establishes execution.

## Selection rules

G01 keeps everything. G17 selects seed, fixture and testing paths on either end.
All other views use the G02 production candidate population, excluding those
paths and invalid invocations. Host and composition remain unless excluded
by the predicate. Each view keeps matching unresolved observations, even
when missing endpoints prevent graph traversal. Unknown edge types fail.
For each ID the complement and reason are in exclusions.jsonl. A missing
reason denotes inclusion and can be checked against the view's IDs.

| View | Question and additional selection | Limits |
| --- | --- | --- |
| G01 | What did we see across all mechanisms? | Retains invalid rows for reconciliation |
| G02 | What survives fixture removal? | Production tree includes dormant implementations |
| G03 | Which feature references survive? Application and Domain sources among business and policy owners, excluding registration, build units and FKs | Includes calls to interfaces and model types, excludes Host and technical owners |
| G04 | Which endpoints look public? Interface, DTO, controller, event and API/model filenames on either side | Surface proxy. Use the contract inventory for symbol-level visibility |
| G05 | What remains outside that proxy? Exact G02 complement of G04 | Includes composition and external references |
| G06 | Which dependencies affect compilation? Build scope, static imports/exports, calls, signatures and types | Includes dual-scope calls. Project-only and assembly-only cycles remain in views.json |
| G07 | Which operations could run? Runtime flags plus DI candidates, excluding schema constraints | Static candidates only |
| G08 | Which service edges need provider review? Constructor injection, registration, Angular providers/inject and lookup | Constructor parameter types overapproximate injection |
| G09 | Where might reads occur? DbSet and SQL references | Includes sets used only for writes |
| G10 | What can modify data? Staging, property mutation and SQL | Wider than the 45-site staging review |
| G11 | What constrains deletion? All model FKs | Catalog delta is a separate physical comparison |
| G12 | Where are transaction signals? Save, commit and transaction methods | Shared callers do not prove participation in the same transaction |
| G13 | Who references events? Publisher calls and catalog provider/consumer evidence | Missing dynamic names and unverified delivery |
| G14 | What do client features depend on? All frontend sources | No bundle or template reachability proof |
| G15 | Which build inputs are coupled? Project, assembly, package and bare package targets | No transitive npm lock graph |
| G16 | What is composed? Host, client, registrations and Angular provider edges | No observed deployment topology |
| G17 | How do fixtures affect coupling? Seed, Testing, Tests, Fixtures and spec/story paths | Observer excludes most tests by design |
| G18 | Which external identities are known? Package targets, framework tokens and external transaction operations | Backend ignores most framework calls upstream |

## Reading a result

Each JSON view carries site IDs, sparse directed matrix with counts per type,
SCC membership, typed cycle witnesses with locations, node metrics and condensed
DAG arcs. The first sorted member identifies each component. All 31 owners
remain as potential isolates. Cross-owner traversals add observed assembly
and package vertices. Local edges stay in site totals only. Concentration
is the largest directed pair's share of resolved cross-node sites. Fan counts
distinct neighbors. Instability is outgoing divided by total degree, null
for isolates. Depth counts longest condensation path to a sink. DOT exports
use the same directions. Cyclic components carry triage labels, not authorization
or policy decisions. Inspect G03 and G10 within mixed composition components.
Review the FK and write inventories before judging individual arcs.
