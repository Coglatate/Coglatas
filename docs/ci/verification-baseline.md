# CI verification baseline

This observation supports [#3236](https://github.com/Coglatate/Coglatas/issues/3236)
under [#3230](https://github.com/Coglatate/Coglatas/issues/3230). It covers one
Push/PR candidate sampled on December 21, 2026 JST. It does not establish a
service-level percentile or a before/after optimization result.

## Push and PR update

The Actions head SHA was `f27efd274c1116afa907e5f1a4e656b0ad843cb6`.
Across 12 listed Push and PR runs, the earliest creation was 15:46:17 UTC
and the final result was 16:16:24 UTC. The observed interval was **30m 07s**,
already seven seconds over target. GitHub run creation is a proxy for the
trigger and can omit earlier delivery delay.

| Measure | Observed result |
| --- | --- |
| PR CI run creation to completion | 30m 04s |
| PR CI first runner start to completion | 30m 02s |
| Runner execution across 26 non-skipped jobs from all 12 runs | 5,767 job-seconds (96.12 runner-minutes) |
| First-attempt workflows | 9 successful, 3 skipped, 0 failures, 12 total |
| Retry overhead in this cohort | 0 recorded job-seconds |
| Published PR CI artifact bytes | 1,116,981,827 at collection time |
| Clearly named cache/artifact/download/upload steps in PR CI | 292 job-seconds summed across successful steps. This includes cache handling and does not measure network transfer alone. |
| Cache effectiveness | Unmeasured. Step durations alone do not identify cache hits. |

The observed critical chain in [PR CI attempt 1](https://github.com/Coglatate/Coglatas/actions/runs/50645865101/attempts/1)
was preflight (3m 33s), .NET build producer (3m 04s) and
[security-scan](https://github.com/Coglatate/Coglatas/actions/runs/50645865101/job/156278406079)
(23m 21s). The initial preflight started two seconds after run creation.
The two downstream jobs started one and two seconds after their respective
job records were created. These timestamps do not separate scheduling from
runner provisioning. The security job spent 17m 21s inside its parallel
runtime-lane step and 3m 20s generating and verifying the SEC-01/AV-MIG
contract. The job-level data cannot identify the last-finishing child lane.

The Push and PR both ran LegacyNameGuard. Confirm equivalent inputs and
required-context obligations before proposing deduplication. Existing routing
and artifact work from #3190, #3198 and #3200 is included in this sample.
Open #3158 owns a separate Main artifact split. Open #2599 already addresses
security lane timing attribution and remains the place to reconcile that
instrumentation before any duplicate pilot.

## Reproduction

Run the read-only commands from an authenticated GitHub CLI session. Inspect
job attempt, completion and runner attribution before summing integer
second durations. Count the job once per native job ID and attempt. Retain
skipped runs separately and compare the workflow file at the reported head
with the effective PR workflow before making source-level assertions.

```sh
gh api --paginate 'repos/Coglatate/Coglatas/actions/runs?head_sha=f27efd274c1116afa907e5f1a4e656b0ad843cb6&per_page=100'
gh api --paginate 'repos/Coglatate/Coglatas/actions/runs/50645865101/jobs?filter=all&per_page=100'
gh api --paginate 'repos/Coglatate/Coglatas/actions/runs/50645865101/artifacts?per_page=100'
```

Repeat the jobs query for each run in the first response. Compute elapsed
time from the earliest applicable workflow creation to the last result.
Calculate job-seconds from runner-backed start and end timestamps. The
existing [merge queue collector](merge-queue-metrics.md) remains the source
for the separate queue cohort. A wider window, test identities, effective
selection comparison, dependency and artifact transfer attribution, cold/warm
splits and measured before/after savings remain open. Nightly and Weekly
ceilings require separate observed samples. This documentation has no CI
execution effect. Revert the documentation commit to remove it.
