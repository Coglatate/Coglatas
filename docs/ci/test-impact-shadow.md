# Angular test impact shadow comparison

Part of #3236. This offline pilot reads an exact tree diff and compares a
hypothetical selection to a full-suite result that already exists. It contributes
no workflow result and performs no builds. Use it alongside the existing router
and CI jobs. Delete or stop invoking the pilot to roll it back.

```sh
python3 scripts/ci/compare-test-impact.py <base-sha> <tested-sha> --full-receipt <local-receipt.json>
python3 scripts/ci/test-compare-test-impact.py
```

The pilot selects changed feature spec files when the entire diff consists of
modifications to existing Angular feature specs. Missing trees, added or removed
files, and production, shared, configuration, IAM, persistence, migration, CI,
and release changes use full selection. This does not qualify production-source
impact or use an import graph.

Supply a locally prepared receipt from one first-attempt full Angular unit test
run with `revision`, numeric `runId` and `attempt`, `complete`, and `tests`.
Every test row carries a repository-relative `file`, a stable `id` scoped to
that file, and `outcome` of `passed`, `failed`, or `skipped`. Set
`complete` only for a complete first result with all files represented.
Retain retry receipts independently from the first attempt. The summary
reports a complete retry as `retry-only`, with its run and attempt and no
missed-failure count. The summary keeps counts and selected paths local and
does not include test IDs.

Alternatively, replace `tests` with `vitestReport` and `sourceRoot`.
`vitestReport` points to the producer's
[Vitest JSON report](https://vitest.dev/guide/reporters#json-reporter).
Use the exact checkout root from the producer, and confirm independently
that the report belongs to the named revision and run attempt. Set
`complete` only for a full, unfiltered run with first results available.
Per-suite import or setup errors without failing test IDs and inconsistent
totals prevent a zero-miss observation. Vitest display names can repeat.
For one native report, the comparator distinguishes entries by file and
position. Those positions are not identities across runs. Keep reporter output local.

For a local diagnostic run, set `producer` to `local` and provide the
`reportSha256` instead of a GitHub run ID. This requires the original
`vitestReport`. Use Angular's
[JSON reporter and output-file options](https://angular.dev/cli/test) on
the exact, unfiltered checkout. The result identifies local evidence
separately from hosted CI. The digest binds the report bytes. It does
not attest the checkout, test environment, or completeness.

An omitted full-suite failure falsifies the selection for that receipt.
Missing evidence, a different tested revision, zero execution, and selected
files with no executed test cannot establish a zero-miss observation. A shadow
selection result does not establish runner savings or failure-detection latency.
Measure actual setup, cache, transfer, execution and timing costs through #3236
before considering a workflow consumer.

## First local comparison

The exact checkout at `bc3165573277c39e76c429840f3077b2a2cda787` changed only
`aq-management.spec.ts`. Windows Node 24.22.1 installed locked dependencies
in 104.78 seconds. The full Angular run took 709.31 seconds and exited 1.
The native report included 3,131 tests, of which 3,100 passed and 31 timed
out. The hypothetical selection covered 115 tests and excluded 20 of the
timeouts.

The retained [hosted Main run](https://github.com/Coglatate/Coglatas/actions/runs/51507347175)
was green. It has no comparable test-level receipt. The local timeouts show
that narrowing excluded observable failures in this environment. They do not
establish regressions at the source revision or a runner saving. This
selection remains shadow-only and fails the zero-miss promotion target.
