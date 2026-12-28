# Read-only CI diagnostic summary

Use the existing [Qodana guard summary](qodana-guard-diagnostic-summary.md)
for aggregate rule-budget failures. Use this command for compiler text,
SARIF, TRX, JUnit and OpenGrep exit evidence:

```bash
python3 scripts/ci/summarize-ci-diagnostics.py < local-evidence.json
python3 scripts/ci/test-summarize-ci-diagnostics.py
```

Supply a JSON array with one entry per report. Each entry specifies the
full `revision`, numeric `runId`, `attempt`, `jobId` and `step`, and the
step `conclusion`. The `kind` is `compiler`, `sarif`, `trx`, `junit`, or
`opengrep-exit`. File-based entries use `path`, resolved from the working
directory. Omit `path` when evidence is unavailable. For OpenGrep, use
`exitCode` from the scanner step. Keep the manifest and original evidence
local. Stop invoking the command to disable it.

Compiler input supports standard MSBuild-style location lines for CS, TS
and NG diagnostics. SARIF accepts compiler IDs and the reviewed Qodana rule
catalog. A report counts omitted rule IDs. Only exact repository-relative
tracked paths at the supplied revision can appear in the output. Public
output omits messages, absolute paths, test names, and arbitrary fields.
The Qodana container's known `solutionDir` root is recognized explicitly.
Diagnostics group by revision, attempt, tool, format, rule, severity and
verified location. Records without a known tool or location stay scoped to
their original job and step. Replaying both published Qodana inventories
from Main CI #1032 preserved the two implicated source locations and linked
each to evidence from both jobs.

TRX and JUnit expose outcome counts per report so separate tests and retries
keep their own source evidence. Missing, invalid, skipped, cancelled, and
zero-discovery reports have distinct output states. OpenGrep exit 3 is
reported as incomplete coverage. This command writes a local summary to
standard output and changes no workflow conclusions or required checks.
