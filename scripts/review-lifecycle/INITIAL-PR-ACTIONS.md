# Initial PR triage from Actions

The observation workflow runs on reviewed `main` with read-only permissions.
Dispatch without a PR number to scan, or supply a PR number to evaluate that
specific item. The scheduled cadence targets 15 minutes and is disabled unless
`INITIAL_PR_TRIAGE_OBSERVE_ENABLED` is explicitly set to `true`.

A scan lists one page of at most ten newest open PRs, filters drafts, and
checks eligibility for at most three. It checks remaining API quota before
those item checks. Each item uses bounded label and review pagination. A
malformed response, insufficient quota, or changing evidence can prevent
qualification. The current scan can omit older PRs indefinitely. Scheduled
writes need a durable cursor with measured coverage under arrival churn and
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
approval, branch protection, or exclusion of another writer. No workflow
calls this adapter.
