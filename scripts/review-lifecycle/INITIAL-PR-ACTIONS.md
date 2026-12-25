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
PR from the band. The historical start key moves by one issue number each
full rotation, wrapping at the band's end. This reaches every key in a stable
full band over 32 complete rotations. Arrival or departure of PRs in earlier
bands does not move the current band's bounds.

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
recent slot overflow and page truncation, historical starting key and selection,
still-unchecked in-band count, and the observed count beyond the rotation
limit. Empty bands are valid. A delayed or skipped execution does not confirm
observation for the missed window. There is no persistent deduplication or
delivery guarantee. The catch-up window can expire or repeatedly overflow.
Membership churn can change which PRs are observed, and PR numbers above the
limit are outside historical rotation.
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
digest. Independent approval must be bound to that tuple. A protected GitHub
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
`refs/heads/initial-pr-canary-authorization`. That independently protected
ref must carry `governance/initial-pr-canary-authorizations.json` with
`schemaVersion: 1` and a bounded `reservations` list. Each reservation
binds `repositoryId`, `runId`, `attempt`, `number`, `headSha`, `mainSha`,
and `planSha256`, with state `consumed`. An operator records `consumed`
before releasing approval, even if the workflow never issues a POST. The
adapter rejects duplicate PRs and runs. Retained entries quarantine those
targets across runner loss. The register's review policy must forbid
removing or rewriting them; this adapter cannot prove that property or
recover an uncertain operation.

The caller must obtain the expected register SHA from independent operator
authorization and the run ID and attempt from trusted Actions context. It
must recheck this adapter immediately before the POST alongside the trusted
revision and external-writer guards. The parser alone does not prove reviewer
approval, branch protection, or exclusion of another writer.

### Manual canary draft

The separate manual-only canary workflow plans one selected PR. Its write
job is disabled unless the repository opts in and the dispatch explicitly
requests apply. Before opting in, provision the independently protected
authorization ref and the `initial-pr-triage-canary` environment with
main-only branches, required independent reviewer, self-review disabled,
and administrator bypass disabled. Independently verify the advanced worker
and other writers are excluded. The read credential for the existing external
writer gate needs Actions, Pull requests, and Variables read on this repository.

Dispatch on current main. While the protected environment job is waiting,
inspect the read-only plan artifact, record the exact run and first attempt as
consumed on the separate register ref, and pin that register commit through
the environment secret `PR_CANARY_REGISTER_SHA`. The environment supplies
the separately verified environment and reviewer IDs, exclusion acknowledgement
and external-gate read credential. Confirm these belong to this environment
and are never supplied as repository-wide secret fallbacks. The job checks
approval history for the expected independent reviewer and environment, and
rechecks the reservation, current main, and writer gate before its single
POST. A main advance during approval invalidates the dispatch. If interrupted,
leave the PR quarantined even when the runner never uploads an outcome.

The write-permission exception in this draft still requires review. Do not
provision, dispatch or enable this canary until the operator prerequisites
and live API permissions have been verified.
