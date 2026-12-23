# Pull request review projection (offline prototype)

This module projects normalized, trusted review evidence into proposed labels.
It is a pure function: it does not access GitHub, set labels, request reviews,
change required checks, or decide whether a PR can merge. Existing native GitHub
rules and `scripts/ci/evaluate-governance-pr-review.py` remain authoritative in
their existing scope. No production workflow calls this prototype.

A future trusted adapter must fetch and paginate reviews, requests, threads and
applicable policy, establish reviewer eligibility and authorized exemptions,
and determine whether changes occurred after each review. It must fail closed
when permissions or completeness are unknown. These requirements are not
implemented here. Inputs must not be inferred from issue bodies, PR descriptions,
CI results, or untrusted comments. The `policy` field represents a separate,
evidence-backed native-policy evaluation, not a flag a contributor can assert.

The function returns `None` for the primary state if review, request, reviewer
eligibility, or required policy evidence is incomplete. Draft and explicitly
exempt items have dedicated states; closed items have no active state. Latest
substantive decisions are selected per eligible reviewer; comment-only reviews
do not replace a decision, and author reviews cannot satisfy approval. A
latest dismissal with prior substantive decisions is left unresolved for
native review-history reconciliation. A
verified later change can lead to re-review or an informational stale-approval
attention label, but does not by itself say that GitHub invalidated an approval.
Native policy remains decisive. Thread resolution is surfaced separately.

Run deterministic tests with:

```sh
python3 -B -m unittest discover -s scripts/review-lifecycle -p 'test_*.py' -v
```

This does not implement issue triage, deadlines, CODEOWNERS resolution, review
request history, pagination, historical review reconstruction, notification,
reconciliation, or label assignment. A live integration requires independent
security review, trustworthy adapters, full policy evidence, and validation
against actual rules before any labels are written.

## Proposed deadline calculation

`deadlines.py` provides a separate offline calculator with proposed calendar-hour
defaults in `deadline-policy.json`: initial issue triage 72 hours, initial PR and
re-review 48 hours, and a review request 72 hours. The proposed priority
configuration overrides these with 12 hours for `p0` and 24 for `p1`; these are
not existing repository commitments or severity classifications. The policy is
not enabled and performs no labeling, notifications, or closures.

The caller must supply the authoritative start of the *current* obligation,
including a new start after reopening or re-request. Missing or future start
values produce an unknown result. Closed, draft, and explicitly deferred items
are excluded. The deadline is calculated using elapsed UTC time and displayed in
the configured IANA time zone; business-hour calendars are not implemented.
The calculator does not derive historical timestamps or determine if a review
obligation was actually resolved. A reviewed adapter and actual policy adoption
are prerequisites for live use.
