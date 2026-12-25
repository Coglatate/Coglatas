# Initial PR triage from Actions

The observation workflow runs on reviewed `main` with read-only permissions.
Dispatch without a PR number to scan, or supply a PR number to evaluate that
specific item. The scheduled cadence targets 15 minutes and is disabled unless
`INITIAL_PR_TRIAGE_OBSERVE_ENABLED` is explicitly set to `true`.

A dispatch scan lists one page of at most ten newest open PRs, filters drafts,
and checks eligibility for at most three. A scheduled run instead divides the
issue-number range 1–8192 into fixed bands of 32. It selects the band for the
wall-clock 15-minute window at execution. It checks remaining API quota before
collecting bounded open-PR inventory with before/after counts. It observes one
newest nondraft PR also present in that inventory and up to two historical
PRs from the band. The historical start key moves by two issue numbers each
full rotation, wrapping at the band's end. This reaches every key in a stable
full band over 16 complete rotations. Arrival or departure of PRs in earlier
bands does not move the current band's bounds.

The artifact records the window, exclusive lower and inclusive upper bounds,
inventory digest and observed count, recent selection, historical starting key
and selection, still-unchecked in-band count, and the observed count beyond the
rotation limit. Empty bands are valid. A delayed or skipped execution does not
confirm observation for the missed window. Membership churn can change which PRs
are observed, and PR numbers above the limit are outside historical rotation.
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
