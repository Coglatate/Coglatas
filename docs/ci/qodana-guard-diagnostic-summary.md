# Qodana guard diagnostic summary

The opt-in CLI groups identical rule-budget deltas from Main CI's Qodana
Community and Cloud guard steps. It keeps both job outcomes and links.
Grouping applies within one revision, run and attempt. A shared delta
describes aggregate debt and carries no source location or finding identity.

Run from the repository root with Node.js:

```bash
node scripts/ci/summarize-qodana-guard.mjs < evidence.json
node --test scripts/ci/summarize-qodana-guard.node-test.mjs
```

The input is a JSON array of run entries. Supply evidence from the same
run attempt as the job metadata:

| Field | Source |
| --- | --- |
| `revision`, `runId`, `attempt` | Run attempt metadata. Use the full head SHA and numeric run ID and attempt. |
| `jobs` | Job records for that attempt. Supply the API's numeric `id`, `name`, `conclusion` and `steps` with each step's `name` and `conclusion`. If using `gh run view --json jobs`, map `databaseId` to `id` and verify the attempt. |
| `jobs[].guardSummary` | Existing project-model summary JSON from the exact job, or its JSON block from authorized logs. Omit this field if unavailable. |

Keep the input local. The output copies only reviewed rule IDs, validated
run and job identities, outcomes, and numeric debt counts. Rule IDs outside
the allowlist contribute to the omission count. Jobs with omitted IDs remain
separate because their debt signatures cannot be compared safely. Earlier
project-model or threshold failures take precedence over rule budgets, in
the same order as the guard.

[Main CI #1032](https://github.com/Coglatate/Coglatas/actions/runs/52100394768),
attempt 1 at `54dd6adb65d407fd900d12c78d61261023584f4b`, reported the same
two deltas in both failed jobs. The regression test replays those job
identities and counts with synthetic fields for the preceding guard checks.
The expected result is two failed job records and one shared rule-budget
group with two deltas.

This pilot covers aggregate Qodana guard evidence. Compiler, SARIF, TRX,
JUnit and scanner completeness remain under #3852. Running the CLI is
optional and independent of the workflows. Stop invoking it to disable the
summary.
