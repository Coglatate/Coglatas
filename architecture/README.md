# Boundary observation • proposal for #3899

No product enforcement. Keep a modular monolith. Use Node 26, Git and
the pinned .NET SDK. The PRs are independently reviewable against
bfb5a9897da16db04795b6c7b6684aa413d977d6. Run the combined analysis
with the backend tools from #3915 in the **same** clean checkout. To
replay the measured history before merge, use a detached worktree at
b8701883e0bb757ec8196e7c8e2b1607efbefc6c. In that worktree overlay only
observer paths from the reviewed observer commit (replace OBSERVER below).
Use a fresh worktree to avoid replacing any local files.

~~~powershell
git restore --source=OBSERVER --worktree -- architecture/modules.json architecture/exceptions.json ':(glob)tools/architecture/*.mjs' tests/architecture/observe.test.mjs
git add -- architecture/modules.json architecture/exceptions.json ':(glob)tools/architecture/*.mjs' tests/architecture/observe.test.mjs
git commit -m "Pin observer code for local replay"
~~~

Preserve product inputs. Record the source parent, observer revision and local
replay commit separately. The reports use the replay commit as their revision.
Keep generated output outside Git.

~~~powershell
npm --prefix frontend ci --ignore-scripts
node --test tests/architecture/observe.test.mjs
dotnet build src/Coglatas.Web --no-incremental "-p:CustomAfterMicrosoftCommonTargets=$((Resolve-Path tools/architecture/backend/Capture.targets).Path)" -p:RestoreLockedMode=true
dotnet run --project tools/architecture/backend -- ../backend-evidence
node tools/architecture/backend/stewardship.mjs ../backend-evidence
node tools/architecture/observe.mjs ../backend-evidence
node tools/architecture/check.mjs ../backend-evidence 2026-12-30
node tools/architecture/identity.mjs
node tools/architecture/lineage.mjs
~~~

Start with an empty directory. Stop on errors. Observation exit 2 means
partial output with missing inputs, compiler errors or ownership gaps.
A partial output can be inspected with check but cannot qualify a ratchet.
Without backend evidence, frontend inspection alone is partial. Use full history.
The initial local experiment used Node 24.22.1 and installed just the locked typescript@6.0.3 outside the
checkout via NODE_PATH. No npm dependency changes. See #3914 for the separate
manifest CLI and offline consumer tests.

For iterative inspection, pass an optional cache file outside the checkout as
the second argument to `observe.mjs`. The cache reuses TypeScript's emitted
import and export specifiers for unchanged source and compiler inputs. Each
observation still parses current source, resolves modules, applies ownership,
replaces edges and rebuilds every SCC. Deleted files leave the cache and graph.
The ratchet requires an uncached observation. Run the differential cache
fixture after installing the locked frontend TypeScript.

~~~powershell
node --test tests/architecture/frontend-cache.test.mjs
~~~

## Evidence contract

- inventory.json expands modules.json v1 selectors to tracked source paths,
  inferred assembly and namespace sets, candidate entry points, contracts,
  other implementation paths, table proposals, test filename hints, observed
  build/runtime edges and directions requiring review. Namespaces are observed
  on edges. Assembly identities follow project folders. No file visibility,
  ACL, test coverage or maintainer assignment is implied. Responsibility is a
  hypothesis. Require exactly one selector per scanned file. Unsupported
  generated patterns and new paths need explicit review.
- Source scope is src C#, frontend/src TS/styles/templates except spec and
  stories TS, and the Python ProjectIDE preview excluding its test. Migrations
  are owned, excluded from symbol analysis. No bundle reachability assumption.
  Manifest, tooling, workflow and deployment paths are catalogued separately.
  Inactive coglatas-frontend, hosted output, node_modules, obj callers, external
  engine code, non-source assets and tests are outside the production graph.
- edges.jsonl retains locations, evidence, confidence, revision, directness,
  scope and resolution. File owners from/to yield to entity and FK table
  proposals for persistence edges. Matrix counts sites by type. Views count
  distinct directed pairs per type, exclude same-owner edges and use sorted
  iterative Kosaraju. Witnesses are representative, not exhaustive.
  metrics count distinct neighbors, instability is outgoing divided by total
  (null when isolated), depth is longest path on the SCC condensation.
  Render modules.dot with Graphviz if installed. Inspect unresolved.json
  before interpreting zeroes. Unassigned includes project files.
- TypeScript compiler resolution follows frontend/tsconfig.json. Import type,
  mixed named type, erased static specifiers, lazy imports, standalone imports,
  injection and selected route/provider links are separate. Bare package names
  identify requests only. Local inject tokens, aliases, computed expressions,
  templates, decorator transforms and bundle reachability are incomplete.
  No assumption about runtime NgRx, network traffic or event delivery.
- history.json uses 100 first-parent revisions, current paths only, deletes
  and renames without similarity matching, no author inference. Exclude
  commits touching over 100 mapped files. Counts are raw co-change frequency.
  Compare changes, pairs, modules and together. Never extrapolate from sparse
  samples. Truncated history is reported.

## Governance and qualification

Use existing ArchUnitNET layer tests (#821/#823), ProjectIDE controls (#831,
pending #3913), Angular boundary script and Forms specification evidence
(#3234/#3454). Keep #822 loading review and #828 promotion independent.
Coglatate/code-analysis at c15a19ead21ade9801b52acd9ba8673e61f61e9d58f92eec44bf39fa7d685cb6
has a private recursive SCC routine in architecture.mjs. Avoid a new external
dependency and recursive stack limits. Reconcile projections before sharing
a producer. MSBuild and Roslyn supply symbols. EF metadata supplies model
relations. PostgreSQL remains authoritative for deployed effects. ESLint and
text gates alone cannot resolve these cross-language edges.

All checks are advisory. The rule column names the proposed owner and
review priority. Each named test in tests/architecture/observe.test.mjs
checks a clean and a deliberately invalid input. Diagnostics include id,
scope, detail and fingerprint. Output examples below are synthetic.

| Rule / owner / priority | Risk and example | Detector, coverage limit and repair |
| --- | --- | --- |
| ARCH-001 Kernel P0 | kernel → task couples policy | Classified edge fixture only. No Kernel exists. Keep feature behavior local. |
| ARCH-002 Kernel P0 | kernel → ef leaks storage | Classified fixture only. Invert adapter behind application port. |
| ARCH-003 #825 P1 | a → b closes cycle | Each typed direction inside SCC. Review ownership, then remove unnecessary dependency or invert contract. No dispatch proof. |
| ARCH-004 #3903 P1 | private implementation imported | Persistence paths, internal folders and Internal namespace hint. Expose explicit service. False positives include composition. |
| ARCH-005 #3904 P0 | foreign staging | Direct resolved write to other proposed owner. Approval unknown. Obtain owner review or coordinate within current transaction. |
| ARCH-006 #3869 P0 | activation guard removed | Symbol call presence in ProjectActivationService only. Restore CanManageProject and test commit race. Cannot prove control flow or IAM equivalence. |
| ARCH-007 #3863 P1 | public type removed | Compare assembly and public type names with supplied prior report. Unavailable without prior API. Review signatures and wire changes separately. Restore compatible shape or approve version. |
| ARCH-008 #804 P1 | undeclared direct import | Frontend package roots against dependencies, including erased references. Confirm reachability then declare or remove. No NuGet policy inference. |
| ARCH-009 #823 P0 | UI.Core → persistence | Resolved UI.Core and frontend edges to Persistence or Infrastructure references. Use host injection. No reflection coverage. |
| ARCH-010 #832 P1 | expired waiver | Date and exact fingerprint checks. Remove debt or request time-bound review. |
| ARCH-011 #3907 P1 | sha.length equals 40 | Width candidates, including unknown purpose. Review algorithm context per lineage.md. |
| ARCH-012 #3908 P0 | lock mismatch | Separate #3914 validate.mjs on synthetic bundle. Regenerate lock from verified sources. No trust guarantee. |

OBSERVE saves findings.json. BASELINE requires immutable input/tool revisions,
review classifications (repair, temporary debt, false positive or unresolved)
and owner sign-off. Never adopt observed debt automatically. Fingerprints use
SHA-256 over rule, scope and detail. A cycle tracks direction and kind,
widths track file, normalized statement and occurrence. Repeated identical
symbols can collapse. Record exceptions in exceptions.json with rule, exact
scope, fingerprint, reason, owner, positive issue number, created, expires
(ISO date, exclusive) and evidence. No wildcard. RATCHET adds the path to a
reviewed prior findings.json after the date argument. Exit 1 on new findings.
Expired exceptions cannot baseline themselves. Run the observer and check in a
clean checkout. The check verifies digests of its observation inputs. It retains
partial reports for inspection and requires complete captures for the ratchet.
Compiler captures without revision-labelled rows leave ARCH-007 unavailable
and are ineligible for the ratchet. This check verifies capture labels and file
integrity. Rebuild compiler inputs in the recorded checkout before capture.
A baseline must use the same analyzer and configuration,
cover the same rules, and come from the candidate's Git history. Regenerate
older baselines with the current observer before review. Keep baseline approval
and retained output with the review evidence. Fixture CI is report-only. Inspect step outcomes even when jobs
continue. ENFORCE is a future #828 proposal after negative controls, false
positive review, missing-input guards, hosted timings and owner approval.
Target local 1 minute, fast 5, standard 15, queue 30, nightly 6 hours and
separate weekly/release windows. Keep slow evidence off the fast path.
