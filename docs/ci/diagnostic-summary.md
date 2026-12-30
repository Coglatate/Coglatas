# Read-only CI diagnostic summary

Use this command for compiler text, SARIF, TRX, JUnit, ESLint JSON,
OpenGrep exit evidence, and reviewed HTTP contract and PostgreSQL observations:

```bash
python3 scripts/ci/summarize-ci-diagnostics.py < local-evidence.json
python3 scripts/ci/test-summarize-ci-diagnostics.py
```

Add `--qodana-guard local-guard-runs.json` to include the existing
[Qodana guard summary](qodana-guard-diagnostic-summary.md) under
`qodanaGuard`. This option invokes the existing Node parser. Its rule-budget
groups identify a shared guard failure at the observed rule budgets.

Supply a JSON array with one entry per report. Each entry specifies the
full `revision`, numeric `runId`, `attempt`, `jobId` and `step`, and the
step `conclusion`. Entries can also carry the original `jobConclusion`,
numeric `workflowId` and `pullRequest`, and a `prRelationship` of `candidate`,
`dependency`, or `comparison` when a pull request is supplied. The `kind` is
`compiler`, `sarif`, `trx`, `junit`, `eslint`, `opengrep-exit`,
`http-contract`, or `postgresql`.
File-based entries use `path`, resolved from the working
directory. Omit `path` when evidence is unavailable. For OpenGrep, use
`exitCode` from the scanner step. Keep the manifest and original evidence
local. Use `--compact` for the same versioned JSON without formatting
whitespace. Stop invoking the command to disable it.

Compiler input supports MSBuild-style location lines, TypeScript colon-style
locations, and NuGet, MSBuild, and .NET SDK errors without a source location.
SARIF accepts compiler IDs and the reviewed Qodana rule
catalog. A report counts omitted rule IDs. Only exact repository-relative
tracked paths at the supplied revision can appear in the output. Public
output omits messages, absolute paths, test names, and arbitrary fields.
The Qodana container's known `solutionDir` root is recognized explicitly.
Diagnostics group by revision, attempt, tool, format, rule, severity and
verified location. Records without a known tool or location stay scoped to
their original job and step. Fingerprints identify groups within a run attempt.
`location-match` and `step-only` describe confidence in that grouping.
`similarAcrossRuns` links fingerprints across different runs when diagnostics
have a matching location in the exact same Git file blob. Every original group
and job report remains visible. A matching blob cannot establish a shared root
cause, since callers, dependencies, and build context may differ. Replaying both published Qodana inventories
from Main CI #1032 preserved the two implicated source locations and linked
each to evidence from both jobs.

For `http-contract`, supply a locally reviewed observation with operation
`workspace-restore` or `workspace-update`, integer `actualStatus`, and exact
integer `declaredStatuses`. The Workspace restore regression compares an
observed 409 against the declarations for that run. For a negative-request
check, supply `check: "negative-request"` and `expectedRejectionStatuses`
instead of `declaredStatuses`. This preserves the distinction between the
restore mismatch and the Workspace PATCH negative test that observed 200.
HTTP status wildcards and response schema violations are outside this
adapter's scope. Keep request bodies, response
bodies, reproducer credentials, and raw runtime traces in their original
restricted evidence.

TRX and JUnit expose outcome counts per report so separate tests and retries
keep their own source evidence. Missing, invalid, skipped, cancelled, and
zero-discovery reports have distinct output states. OpenGrep exit 3 is
reported as incomplete coverage. This command writes a local summary to
standard output and changes no workflow conclusions or required checks.

For absolute compiler and ESLint paths, `sourceRoot` specifies the checkout
root recorded by the producer. Only paths beneath that exact prefix which
match a tracked path at the supplied revision can enter the summary.

Tag Playwright and Vitest JUnit inputs with `runner: "playwright"` or
`runner: "vitest"`. ESLint JSON reports retain reviewed rule IDs and parse
errors. They omit messages and absolute paths. For a reviewed PostgreSQL
test observation, supply `sqlState` from the failing step or test evidence.
Known SQLSTATE values are classified without propagating query or server text.
Unknown values remain unclassified and do not imply a shared root cause.
