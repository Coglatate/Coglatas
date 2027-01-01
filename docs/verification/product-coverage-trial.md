# Advisory product coverage and import verification

Tracking [#3230](https://github.com/Coglatate/Coglatas/issues/3230),
[#2633](https://github.com/Coglatate/Coglatas/issues/2633),
[#3237](https://github.com/Coglatate/Coglatas/issues/3237) and
[draft #3466](https://github.com/Coglatate/Coglatas/pull/3466).
**PARTIAL.** No threshold, producer replacement, enforcement or publication.

## Execution and interpretation

The opt-in Independent Native Coverage Evidence workflow already checks out
the synthetic PR merge with history. Its existing label, repository and path
conditions remain. Only this combined Linux job has both reports on the same
tested revision. Separate Angular and Linux dispatches can test PR heads.
Do not combine those with merge evidence. No extra test suite invocation.
The controls workflow runs synthetic checks only, including on merge groups.

1. After the existing Angular run, `python3 -B scripts/ci/product_coverage.py capture`
   records the instrumented passing count, LCOV digest, run, attempt and Git
   identity in runner temp. Preserve the independent full roster comparison
   in the Angular producer. The count check cannot replace roster parity.
2. After the existing TRX, binary and native report checks, `python3 -B scripts/ci/product_coverage.py report`
   recomputes the identity. A PR requires both ordered parents. Groups require
   the group head and recorded base ancestor. A manual Main snapshot requires
   the Main ref. Preserve the tested SHA, tree, original base, head, run, attempt
   and workflow with the log. Requalify when the target advances. The old
   record describes only that earlier candidate.
3. The report step warns and exits nonzero on missing or invalid evidence.
   The advisory step stays outside existing gates. A skipped, failed or absent
   step, even on a green workflow, supplies no evidence. Read only the
   aggregate report. The original per-file commitments in product-coverage.json
   stay local to the runner. No raw diagnostic or new artifact upload.
4. An authorized isolated replay may supply QE_VALIDATED_BASE pointing to a
   separately verified, policy-matched Main snapshot of the exact base. Preserve
   both producer receipts. The optional reader compares integer fractions,
   marks changed denominators for review, and never certifies equal-size
   inventories. It trusts the operator's prior qualification of the base.
   No automatic baseline retrieval. Missing baseline means regression
   assessment is BLOCKED. Never download a PR-specified baseline with secrets.

### What is measured

Use Git's new-side zero-context ranges between the base and tested tree.
Compare the two blobs for detected renames. An undetected rename is an
addition and a deletion. Deleted lines cannot count as covered. Use the
incumbent src C# mapping and Angular scope predicate. Exclude bin/obj,
test, story, mock and declaration families per those predicates. Do not
silently extend generated exclusions. Existing tracked generated code,
including migrations, retains incumbent semantics pending owner review.
Operational Python, scripts, retired UI and hosted JavaScript are outside
the two product denominators. Validate all LCOV records before separating
nonproduct files. A summary disagreement blocks this projection, even if
the original inventory can report it separately.

A .NET line is a sequence start with any positive visit. Count individual
branch points on changed start lines separately. Angular DA lines have no
qualified branch projection here. Lines without measurements include both
non-executable lines and missing mappings. Report them as unmapped. Never
interpret zero measured changes or incomplete inventory as full coverage.
The serial producer remains authoritative. [#3922](https://github.com/Coglatate/Coglatas/pull/3922)
records 29 historical changed states. Raw visit counts must first become
Booleans for this projection. Their native discrepancies remain open.

### Import boundary

The offline compare_import function accepts a validated Main snapshot and
a separately pinned synthetic project and analysis. It compares exact native
report digests, tree, revision and per-path line/hit commitments. Equal
percentages can mask swapped hits. A match establishes only these line
states. Multi-line statements, condition counting and missing executable
lines need a separately reviewed mapping. No live server, credentials or
agent access to analyzer output. See [#3941](https://github.com/Coglatate/Coglatas/pull/3941)
for the operational and license holds.

## Tool and simplification register

| Existing producer or consumer | Decision and rationale | Verification, cost and rollback |
| --- | --- | --- |
| VSTest 18.13.0, xUnit 2.9.3 and Coverlet collector 10.1.1 feeding Linux and Windows | RETAIN. OpenCover has native point identity. A dotnet-coverage or runner switch would confound #3237. | High migration cost. Replay outcomes, cancellation, roster and per-point differences before switching. Keep the serial lane. |
| Angular CLI, Vitest and Istanbul 5.1.2 | RETAIN. Existing LCOV reader and independent instrumented roster have different responsibilities. | A provider change needs executable-line and branch inventory comparison. Keep the lock and original LCOV. |
| Coverage conversion and aggregation | SIMPLIFY. Use validated original reports. ReportGenerator can render summaries but cannot verify lane provenance or replace #3922. | Low cost here. Revert the advisory steps without changing collectors or evidence. |
| Changed-line comparison | DEFER replacement. Git and existing native readers need no new dependency. diff-cover remains a candidate for an independent rendering cross-check. | Require identical rename, base, branch, absent-line and source semantics. Never infer equivalence from percentages. |
| Qodana reconciliation, ReSharper SARIF checks and GitHub Code Scanning | RETAIN. Current consumers depend on native rules and debt controls. | Compare on identical revisions and profiles before removing any adapter. High semantic risk. |
| Diagnostic summaries and historical dashboards | CONSOLIDATE approved diagnostic identities through [code-analysis #7](https://github.com/Coglatate/code-analysis/pull/7). DEFER dashboard and trend migration. | Keep raw evidence at source. Native duplication and maintenance measures are not interchangeable. Remove optional links to roll back. |

## Acceptance and rollback

Run `python3 -B scripts/ci/test-product-coverage.py` and the three companion
suites in product-coverage-controls.yml. Controls exercise Git renames, deleted
sources, wrong merge/group, invalid native records, missing reports, zero
tests, count normalization, denominator drift, baseline changes, and equal
percentages on wrong lines. Real paired base and merge execution, per-file
completeness, workflow cost, group measurement, condition equivalence and
live imports remain BLOCKED. Revert the trial commit to restore the previous
frontend reporter and remove the two advisory steps and offline tests.
Keep all retired services disabled.
