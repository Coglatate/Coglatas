# Offline issue triage projection

`issue_triage.py` describes a proposed issue-review projection. For a verified
new open issue it proposes initial review-required, triage and needs-triage
metadata. It proposes unassigned only when a trusted adapter has established
that no authorized reviewer is assigned. A normal assignee is not automatically
an authorized reviewer.

For existing issues, review decisions must be both authorized and current. A
verified obsolete decision yields re-review; unknown, contradictory, or
unauthorized evidence yields no primary state. Closed issues have no active
review obligation and are not presumed approved. The caller must determine
whether reopening or a requirements change invalidated a decision.

This module is not wired to GitHub events, issue comments, Projects or labels.
It does not parse commands or authenticate actors. A separately reviewed
adapter and repository policy must provide trustworthy authorization, current
review evidence, initial-event identity, and exception handling before live use.
Arbitrary contributor text cannot assert these facts.

Run `python3 -B -m unittest discover -s scripts/review-lifecycle -p 'test_*.py' -v`.

## Initial issue adapter (disabled)

`apply_initial_issue.py` and `initial-issue-triage.yml` provide an additive
opened-issue path behind the repository variable `INITIAL_ISSUE_TRIAGE_ENABLED`.
The variable is not enabled by this change. The adapter requires an active
registry, active selected labels, explicit per-label ownership by this adapter, and matching live label metadata.
Review and merge the policy and provision labels before enabling the variable;
do not enable it from an unreviewed branch.

The workflow checks out the trusted event commit, separates read-only planning
from the write job and re-reads the item immediately before adding labels. It
checks the event and live immutable repository ID and fails the write job if
the default branch has advanced since the event. Such an issue needs manual
inspection because scheduled issue repair is not yet implemented. It
limits each GitHub API call to 30 seconds without automatically retrying writes,
and emits a flushed write-start record to the workflow log before a POST. The
log is not a durable transaction journal: runner or log loss can leave the
outcome unknown, and a concurrent actor can still add the same label. The adapter
only handles freshly opened issues, and skips existing competing review, review
type, or status classifications. It never removes labels. A write failure may
have had an unknown outcome; a postcondition mismatch also requires manual
inspection of the run log and live issue. GitHub does not offer atomic
compare-and-swap, and external actors are not serialized by workflow concurrency.
Events delayed over ten minutes fail closed and need a separate repair path.
Reopened issues, PRs, review transitions, batch repair, rollback and historical
migration are not implemented by this adapter. No approval or merge eligibility
is inferred from a label.
