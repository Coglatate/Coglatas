# Offline issue triage projection

The live workflow's retained intent records the planned operation, not the
outcome of an interrupted POST. Workflow rerun attempts cannot apply; inspect
the retained intent, logs and current issue before any separate recovery. A
separate run is not fenced, and a fresh read alone cannot establish whether an
earlier in-flight request will complete. Main revision revalidation immediately
before POST cannot make that check atomic with the write.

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

## Issue event adapter

After separate owner approval, dispatch **Prepare Issue Canary Fixtures** once
from reviewed `main` with `prepare-reopened-and-edited-fixtures`. It requires
initial triage enabled, both canary switches false and both selectors empty.
The workflow uses the repository Actions token so fixture creation does not
trigger the issue-open workflow. It checks for an existing fixture before
creating the fixed pair and logs each returned and verified issue number.
Confirm both fixtures are open and unlabeled before using the canary controls.
If preparation is partial or uncertain, inspect the run and repository before
any further action. Do not rerun the workflow. Preparation does not edit or
close issues, change labels, or change repository settings.

`apply_initial_issue.py` and `initial-issue-triage.yml` provide an additive
opened-issue path behind the repository variable `INITIAL_ISSUE_TRIAGE_ENABLED`.
An independently gated reopened-issue path also requires
`REOPENED_ISSUE_TRIAGE_ENABLED=true`; without that additional switch, reopened
events perform no planning or writes. Edited events independently require
`EDITED_ISSUE_TRIAGE_ENABLED=true`; the master switch must also be true. These
switches are checked at workflow admission; changing one does not cancel a run
that has already started. The adapter requires an active
registry, active selected labels, explicit per-label ownership by this adapter, and matching live label metadata.
Review and merge the policy and provision labels before enabling the variable;
do not enable it from an unreviewed branch.

For an approved reopened-issue canary, set the repository variable
`REOPENED_ISSUE_TRIAGE_CANARY_NUMBER` to the issue number in decimal digits,
without a `#`, leading zeros, or whitespace. Read back the selector before
enabling `REOPENED_ISSUE_TRIAGE_ENABLED`. A configured nonempty selector admits
only the exact issue number, while an empty or unset selector admits all reopened
issues when the switch is enabled. This selector applies only to reopened events.
After the canary, set the reopened switch to `false` and verify it before clearing
the selector. Inspect any admitted first attempts and their receipts because a
variable change does not stop work that has already started.

For an approved edited-issue canary, set and read back
`EDITED_ISSUE_TRIAGE_CANARY_NUMBER` using the same decimal format before enabling
`EDITED_ISSUE_TRIAGE_ENABLED`. An empty or unset selector admits all edited
issues when the edited switch is enabled. The edited selector has no effect
on opened or reopened events. After the canary, set the edited switch to
`false` and verify it before clearing the selector. Inspect admitted first
attempts and their receipts.

The workflow checks out the trusted event commit, separates read-only planning
from the write job and re-reads the item immediately before adding labels. It
checks the event and live immutable repository ID and fails the write job if
the default branch has advanced since the event. Such an issue needs manual
inspection because scheduled issue repair is not yet implemented. It
limits each GitHub API call to 30 seconds without automatically retrying writes.
Before apply, the plan job uploads a 90-day `initial-issue-intent` artifact;
failure to upload prevents the dependent write job from running. The apply job
recomputes the plan and registry fingerprint and refuses a changed intent. A
flushed write-start record identifies that fingerprint. The retained plan proves
intent only: runner loss can still leave whether a POST occurred unknown. Inspect
the live issue and available logs before deciding on recovery. Artifact expiry,
deletion, service failure, and concurrent actors remain limitations. The adapter
handles fresh opened, reopened and edited issues. On reopening or editing it skips an issue with
any existing review, review-type, or status classification, including one of
the target labels, because it does not know whether a historical review remains
valid. Otherwise it adds the three existing triage defaults without inferring a
past review outcome. It does not interpret issue title or body as authorization
or a review decision. Freshness for reopened and edited events uses `updated_at` and the
adapter verifies that this timestamp still matches GitHub's current item.
The retained intent includes event action and update time. The adapter never
removes labels. A write failure may
have had an unknown outcome; a postcondition mismatch also requires manual
inspection of the run log and live issue. GitHub does not offer atomic
compare-and-swap, and external actors are not serialized by workflow concurrency.
Events delayed over ten minutes fail closed and need a separate repair path.
PRs, review transitions, batch repair, rollback and historical
migration are not implemented by this adapter. No approval or merge eligibility
is inferred from a label.
