# Overdue review request operation

`overdue_request_canary.py` provides a bounded additive operation for an open
pull request with at least one current review request past its approved deadline.
It joins the existing complete native review-request snapshot to the paginated
GitHub timeline of request and removal events. The most recent matching request
must be unambiguous. A later draft, ready, closed, or reopened transition causes
the operation to fail closed rather than invent an obligation start. Drafts are
excluded. Current priority is intentionally not inferred from untrusted text or
manual labels; this slice uses the policy's normal request interval.

The checked-in deadline policy and overdue label are proposed; no production
workflow invokes this operation. Applying requires a separately active deadline
policy, active exact label ownership, matching live label metadata, a trusted
caller that checks its current main revision, and a durable pre-write callback.
The caller must pin and revalidate the registry and policy revision, serialize
mutations, retain the callback record before invoking GitHub, and expose an
emergency stop. A callback and revision check are caller-provided interfaces,
not authentication by this module. Never pass untrusted event data as policy.

Before a write, native evidence and labels are fetched again; a changed request,
timeline, PR identity, draft state, or labels stops the operation. The write is
one targeted addition with no automatic retry, followed by a fresh postcondition
check. An uncertain outcome or postcondition drift requires operator inspection.
The operation never removes an existing overdue label: removal requires separate
approved ownership and complete obligation evidence. It does not handle initial
review, issue triage, re-review deadlines, or native merge policy. GitHub does
not expose atomic compare-and-swap for labels, and equal snapshots cannot rule
out transient changes or a concurrent identical addition.
