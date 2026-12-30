# Initial PR triage from Actions

The observation workflow runs on reviewed `main` with read-only permissions.
Dispatch without a PR number to scan, or supply a PR number to evaluate that
specific item. The scheduled cadence targets 15 minutes and is disabled unless
`INITIAL_PR_TRIAGE_OBSERVE_ENABLED` is explicitly set to `true`.

A dispatch scan lists one page of at most ten newest open PRs, filters drafts,
and checks eligibility for at most three. A scheduled run instead divides the
issue-number range 1–8192 into fixed bands of 32. It selects the band for the
wall-clock 15-minute window at execution. It checks remaining API quota before
collecting bounded open-PR inventory with before/after counts. A second read
looks at one page of 100 newest open PRs and checks up to seven nondraft PRs
also present in the inventory. It prioritizes the current window, then the
four preceding windows, newest first. It also checks up to one historical
PR. In two out of every three windows, it uses the fixed band. The start key
moves by one issue number each full band rotation. Each offset remains
reachable within 96 band rotations under a stable inventory and uninterrupted
execution. Earlier bands do not move the current band's bounds. Every third
window instead advances one index through the complete sorted inventory,
including PR numbers above 8192. An inventory of N stable PRs is covered in
3N consecutive windows when observations succeed. A PR already selected as
recent is observed there and the historical slot advances to the next candidate.

The precheck requires 240 REST requests and 118 GraphQL points remaining.
The REST bound includes two main checks, the rate check, up to 20 inventory
pages, one recent page and at most eight plans. A plan can use 27 REST calls,
including two bounded five-page review reads and two bounded five-page label
reads. The GraphQL floor reserves 100 points beyond the two inventory checks
and up to two native snapshots per plan. These checks do not reserve rate
capacity against other clients. The observer stops starting API requests
after 150 seconds of scheduled work and reports unobserved selected items.
An in-flight request can take additional time.

The artifact records the window, exclusive lower and inclusive upper bounds,
inventory digest and observed count, recent lookback bounds and selected items,
recent slot overflow and page truncation, historical rotation mode, starting key for fixed bands, and selection,
still-unchecked in-band count, and the observed count beyond the rotation
limit. Empty bands are valid. A delayed or skipped execution does not confirm
observation for the missed window. There is no persistent deduplication or
delivery guarantee. The catch-up window can expire or repeatedly overflow.
Membership churn can move the inventory index. The fixed-band observation
remains a backstop for PRs at or below the fixed-band limit.
Each item uses bounded label and review pagination. Equal
inventory counts cannot prove a snapshot was atomic. Scheduled writes still need
durable cursor/checkpoint handling, measured coverage under arrival churn, and
rate-budget qualification at the intended 10–15 minute cadence.

The artifact records the run's observations. It grants no permission and is
not a cross-run uncertainty fence. The workflow exposes no production apply
operation. The manual planner requires active registry ownership for the
initial PR adapter, including the approved label metadata and applicability.

## Preconditions for any future write canary

A proposed canary must bind the immutable run ID and first attempt, repository,
exact PR number and head, reviewed main revision, and exact retained plan
digest. Separate user approval must be bound to that tuple. A protected GitHub
Environment can require a reviewer, but its approval alone does not carry the
target or plan binding and does not quarantine another run.

Before releasing the authorized run, an independent protected register must
reserve that PR and preserve the reservation across all later runs, even when
the first attempt expires, disappears, or has an unknown result. Do not issue
a second authorization for that PR until independent reconciliation resolves
the first. Issue comments and run artifacts can be edited or deleted and cannot
provide this guarantee by themselves. The observer and apply helper do not
implement that register.

Operations must establish exclusive control of the label for the target PR
before releasing the canary. Actions concurrency covers participating jobs,
while an App, local process, or other authorized writer can operate outside it.
An external writer acknowledgement does not prove exclusive control. Keep the
production write path unavailable until operators can verify these prerequisites
and a narrowly scoped workflow permission exception is reviewed.

### Local admission adapter

`initial_pr_canary_admission.verify` reads an operator-pinned commit on
`refs/heads/initial-pr-canary-pr-write-authorization`. That independently protected
ref must carry `governance/initial-pr-canary-authorizations.json` with
`schemaVersion: 1` and exactly one entry in `reservations`. The reservation
binds `repositoryId`, `runId`, `attempt`, `number`, `headSha`, `mainSha`,
and `planSha256`, with state `consumed`. An operator records `consumed`
before releasing approval, even if the workflow never issues a POST. The single
consumed entry quarantines its target across runner loss. Freeze the protected
ref at the consumed commit and keep its environment pin fixed for this pilot.
A replacement register entry requires separate reviewed rollout work. The
original `refs/heads/initial-pr-canary-authorization` remains frozen with the
consumed reservation from the Issues-write attempt. Leave its ref and existing
environment pin untouched. The PR-scoped experiment has its own protected,
one-shot ref. Both experiments require their own exact live authorization.
The adapter cannot prove ref protection or recover an uncertain operation.

The caller must obtain the expected register SHA from independent operator
authorization and the run ID and attempt from trusted Actions context. It
must recheck this adapter immediately before the POST alongside the trusted
revision and external-writer guards. The parser alone does not prove reviewer
approval, branch protection, or exclusion of another writer.

### Single-owner manual canary draft

The manual workflow plans one selected PR. Apply requires an explicit dispatch
request and opt-in, a first attempt on current main, and one exact approval
in the initial-pr-triage-canary environment's review history. Before opting in,
configure that environment for main only with the named owner as its required
reviewer and administrator bypass disabled. GitHub's Prevent self-review option
must be off for the owner to approve an owner-initiated run. The owner still
must obtain separate exact user approval before releasing apply.

While the apply job is waiting, inspect the retained plan, obtain explicit
approval of the repository, run, first attempt, fresh PR, head, main revision
and plan digest, then record the reservation as consumed on the separate
protected ref. Pin that commit with the environment secret
`PR_CANARY_PR_WRITE_REGISTER_SHA`,
freeze the ref, and leave the record in place even if the run never issues a
POST. The environment supplies PR_CANARY_ENVIRONMENT_ID, PR_CANARY_OWNER_ID
and the advanced writer exclusion acknowledgement. Keep these settings scoped
to that environment.

Before release, verify the advanced worker and any other external writer are
stopped and drained, with restart fenced until reconciliation. Leave both
competing Actions workflows explicitly disabled and drained for this window.
The canary checks live workflow state and active run counts with the built-in
Actions read permission at the start of guarded apply and again before its
single POST. It also checks the exact approval, pinned reservation, and current
main at both guards. A main advance invalidates the dispatch.

The original attempt on #3680 received HTTP 403 with an explicit Issues-write
grant. This version qualifies the alternative Pull-requests-write grant in the
same protected manual job and on the same label endpoint. The apply job
requests Actions read, Contents read and Pull requests write. A fresh run
must verify its effective token grants and the actual POST and postcondition
evidence. This permission change does not establish that the write will work.

If interrupted, leave the PR quarantined even if the runner never uploads an
outcome. The consumed record remains authoritative across new runs. This
experiment rejects the original target #3680 and quarantined attention
targets #1399, #2596 and #3647. The write permission exception still requires
review and the built-in token's read endpoints need qualification before
enabling apply. Keep apply disabled until these prerequisites are verified.

## Offline source compatibility

`python3 -B scripts/review-lifecycle/scheduled_pr_projection.py COMMIT_SHA`
reports a versioned source fingerprint for a local Git commit. It includes a
fixed dependency inventory covering the read-only observer, protected canary,
competing workflow definitions, registry and supporting code. Missing or
nonregular entries fail the report. The commit identity is recorded separately,
so unrelated changes can preserve the fingerprint. Review the inventory when
adding dependencies or expanding the operation scope.

The report does not verify runtime dependencies, effective permissions,
artifact authenticity, current native evidence, or writer exclusion.
It is an offline diagnostic and grants no write authorization.
