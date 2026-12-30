# Ordinary PR label automation

The canonical registry defines label names, namespace constraints, metadata and owners.
The existing deterministic changed-path classifier supplies evidence. The qualification
report joins the current inventory to those sources and emits a row for every
canonical definition. Exact admitted names are read from `tier1_policy.json` and
bound to their definition, selectors, namespace policy and legacy dispositions.
A new definition or rule appears in observation without acquiring write permission.

`ordinaryAdmissionReviewed` records the checked-in policy decision.
`productionEligible` also requires an exact live label definition in the captured
inventory. Both fields apply to the ordinary PR label workflow. Workflow enablement,
per-PR write gates, and any operation by another workflow require separate runtime
evidence. Conditional evidence from review evaluators remains Tier 2.

## Current evidence

Main `612c9ef0143776775efc5038459e9ae6ab39dd18` defined 187 canonical labels in
21 namespaces. A complete GitHub inventory included 231 labels. It contained 175
exact canonical definitions, 12 missing definitions, and zero metadata mismatches.
Twenty-five existing, owned PR path rules are eligible for Tier 1 evidence review.
Additional deterministic producers, including native Issue Type observations,
appear in the matrix with the remaining ownership, operation and integration gates.

The repository Hooks API returned zero hooks. The signed-in organization
[Webhooks settings](https://github.com/organizations/Coglatate/settings/hooks)
showed none configured. The [organization Projects view](https://github.com/orgs/Coglatate/projects)
showed no open projects and the [repository Projects page](https://github.com/Coglatate/Coglatas/projects)
showed zero linked open or closed projects. Unlinked personal projects were not verified.

The [installed Apps settings](https://github.com/organizations/Coglatate/settings/installations)
showed Coglatas selected on all eleven installations. Ten have PR write access.
Aikido Security has PR read access.
Subscriptions and permissions establish capability. Vendor-side settings,
including consumer behavior and overlapping writers for the exact names, still
need separate evidence. Earlier operator batches have separate approvals and
require writer exclusion. Their existing execution fence now checks this workflow.
Set the repository write switch explicitly to `false` and drain its active runs
before an overlapping operator batch. Drain active operator batches before enabling
Canary or normal mode.

The ordinary and initial PR triage Canary apply jobs share an Actions
concurrency group. Their observation and planning jobs keep their existing
workflow-level controls. The group protects running apply jobs from
cancellation by each other. A newer queued job can replace an existing pending
job, so check both outcomes before restarting a canceled Canary. Review
attention batches and review-thread Canaries retain their existing per-PR
coordination. An Actions concurrency group coordinates its participating jobs
only. Operator, human, unknown App, and older in-flight workflow activity can
still overlap and must be accounted for separately.

The initial reviewed allowlist is empty. Record integration evidence for exact
names in a reviewed policy change. Reverify checked-in workflow and vendor
selectors, confirm sole-writer scope, and finish the rule's positive and negative
fixtures before setting an admission. Supply one PR number, head, admitted label and expected workflow run number
in the reviewed canary policy and validate the live label definition.

## Operating sequence

1. Dispatch `Ordinary PR Labels` on `main` with `mode=dry-run` for a scheduled-window
   preview. When a reviewed canary policy exists, use `mode=canary-preflight` to
   observe its exact PR, head and label outside that window. Verify the read-only job, zero
   attempted mutations, exact metadata, native prestate and qualification artifact.
   In normal observation, the Dry Run reports at most two planned POSTs of four
   labels each and reports any otherwise eligible additions deferred by those caps.
   The read-only job has a separate token and cannot enter the apply job.
2. Set `ORDINARY_PR_LABEL_WRITES_ENABLED=canary` only after admission, Dry Run
   and the deployment gates pass. Dispatch `mode=canary` once for the reviewed
   run number, accounting for earlier Dry Runs and scheduled executions. The
   same run must complete an exact-target read-only preflight. Apply must verify
   the unchanged native prestate and configuration, and the Canary succeeds
   only after one exact addition is independently observed. Verify the run
   intent and `applied-and-verified` receipt against the fetched labels, stable
   PR identity and native `labeled` event by `github-actions[bot]`. Check the
   integration record for unintended activity before promotion. If another run
   consumes the reviewed run number first, use a newly reviewed canary run number.
3. Record the structured receipt in the reviewed `canaryEvidence` field. Use
   the exact `number`, `head`, `label` and `runNumber` from the canary policy,
   `runId` and `mainSha` from the successful run, `nativeEventId` from the
   exact label entry in its `nativeLabelEvents`, and `configSha256` from the
   emitted `canaryConfigSha256`. Normal execution verifies the preceding
   first-attempt main dispatch, successful preflight and apply steps, and exact
   native label event during the apply interval. The apply step's GitHub record
   binds the configuration digest to that run. A change to the reviewed
   admissions, canary target, or path rules that can corroborate namespace peers
   requires a new receipt. Changes to evidence pinned by an admission must be
   reviewed before that admission can run. If
   GitHub no longer retains any required native evidence, run a new canary before
   resuming. Then
   set `ORDINARY_PR_LABEL_WRITES_ENABLED=normal`. Normal mode runs on the
   checked-in schedule at minute 17 every two hours. Inspect the first scheduled
   apply receipt and subsequent read-only proposals for idempotency and coverage.
4. For immediate shutdown disable the workflow in Actions or with
   `gh workflow disable ordinary-pr-labels.yml -R Coglatate/Coglatas`, cancel any
   active write run, and set the repository write variable to `false`. The apply job checks
   workflow state and the current main revision before a POST. Cancellation and
   the live check can race with a POST already in flight.
5. After a failed or cancelled run, audit the streamed intent, native labels and
   label events. Keep the switch disabled until the outcome and remaining
   conflict evidence are understood. Record the audited run number in
   `resumeAfterRun` under normal review before recovery. Earlier failures stay
   visible across later successful Dry Runs. No POST is retried automatically.

The normal schedule starts with eight ready, open main-target PRs per run,
a maximum of two POST attempts and four labels per POST. A full window samples
116 open PRs in about 30 hours under stable inventory and uninterrupted
two-hour scheduling. Scheduled delivery and concurrent inventory changes
affect observed coverage. The earlier review reported 404 PRs in seven days
and 2.56 additions per proposed POST in an operator sample. This deliberately
small initial rate bounds the blast radius. Change frequency and limits through
review and substantiate changes with actual throughput and retry evidence.

The executor verifies complete native changed paths, corroborates current
label peers including legacy mappings, checks exact live label definitions and
rechecks native label activity and the PR after the final write guard, before the
additive POST. Recent label or unlabel events prevent the POST even when the
current label set has returned to its prior state. GitHub's endpoint
provides no conditional update on PR head or current labels. Postconditions
require exact expected label state, stable evidence, unchanged live label
definitions, and native label events for this batch only. Any additional label
activity during verification leaves the write outcome uncertain even if the final
label set matches expectations.
Any uncertainty or detected drift stops writes for the run. Recovery preserves
human changes. The job token has repository contents read and pull requests
write. GitHub documents that this token's label mutations do not initiate
labeled Actions workflows. External App or service behavior requires the
separate evidence above.
