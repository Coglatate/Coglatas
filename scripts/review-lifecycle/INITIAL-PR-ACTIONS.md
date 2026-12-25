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
