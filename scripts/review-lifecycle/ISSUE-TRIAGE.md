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
