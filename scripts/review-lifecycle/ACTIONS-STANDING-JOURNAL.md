# GitHub Actions standing label journal qualification

Hosted Actions remains the proposed execution host. A protected GitHub branch
can persist admission across ephemeral jobs. GitHub's commit mutation binds an
atomic ref update to an expected head. Each journal reservation appends one
operation and consumes shared rolling quota before any label POST. A lost
reservation acknowledgement prevents that job from posting. A pending record
blocks the next admission until independently reconciled.
[GitHub GraphQL commit mutation](https://docs.github.com/en/graphql/reference/commits)

The existing protected canary refs prohibit all updates. Keep them frozen.
Create a separate journal branch, restrict updates to a dedicated repository
GitHub App, and prohibit deletion and non-fast-forward updates in a separate
ruleset without bypass. Keep the approved, independently protected policy pin
separate from journal-writer control. Verify those effective rules before
enabling a credential. Job concurrency is useful for scheduling. Durable
admission is enforced by the observed-head commit operation.
[Ruleset rules and bypass](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)
[Actions concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)

A qualification workflow must run reviewed default-branch code and scope the
journal credential to the approved environment. The journal operation needs
Contents write. Use separate job or credential scopes for PR and Issue label
writes, retain provenance and receipts, and recheck revocation, expiration,
writer exclusion and native state immediately before POST. No workflow or
credential is enabled by the journal library. Qualification must demonstrate
that concurrent reservations racing from the same head yield one recorded
intent, that interruption does not advance a later writer, and that a verified
result closes the retained intent. Use a new dedicated branch and synthetic
records for this trial. The branch, App, environment and workflow trust entry
require administrator review before any live trial.

At the pilot limit of 12 POSTs per rolling day, one admission and one outcome
commit per successful operation produce at most 24 journal commits per day.
The bounded journal currently stops before 512 operations. Qualify
administrator-controlled checkpoint rollover before continuous use. Rollover
must retain replay and unresolved intent fences and every reservation inside
any rolling quota window. Until scheduler delivery and end-to-end receipts are
measured, no production throughput is assumed. GitHub schedules can be delayed,
so future runs must resume from a durable cursor.
[GitHub Actions scheduling troubleshooting](https://docs.github.com/en/actions/how-tos/troubleshoot-workflows)

There is no external compute dependency in this design. If repository policy
cannot isolate the journal credential or the hosted schedule fails its latency
target, reassess a single persistent worker with the existing SQLite journal
and one repository-scoped App instead of operating two independent writers.
