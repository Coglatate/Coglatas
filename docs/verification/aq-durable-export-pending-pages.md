# Inactive durable export pending-work continuation

A caller authorized for a single tenant and requester can now traverse
pending-work candidates in bounded keyset pages. The existing ListAsync
contract retains first-page behavior and uses the same selection predicate.
The exclusive position contains the immutable request expiry and ID, the
scope and the supplied maximum-attempt policy. Each page contains at most
100 candidates. The database performs expiry/ID ordering and continuation;
no offset, row locks, or work-state changes are introduced.

Eligibility is identical to the existing queue selector: initialized queued
or recoverable Building work, unexpired request, current active tenant,
transition time no later than the sampled clock, and remaining attempts.
Legacy, terminal, live-lease, exhausted and future-transition checkpoints
remain excluded. Each page samples the clock independently. An earlier
candidate that remains unauthorized or becomes ineligible cannot prevent
traversal of later candidates when a caller supplies its continuation.
Newly eligible candidates behind that position are revisited on a subsequent
sweep starting without a cursor. This is not a consistent multi-page snapshot
or an automatic fairness guarantee.

The continuation is internal, not a signed external cursor or authority
grant. It must match the explicit tenant, requester and retry policy, with
a nonempty request identity and UTC PostgreSQL timestamp precision. The
existing executor must independently revalidate source/session authority
and acquire the fenced claim for every attempt.

The native regression uses equal-expiry requests, an unprocessed earlier
candidate, cancellation of the continuation row, concurrent earlier enrollment,
legacy and ineligible checkpoints, changed retry limits and malformed scopes.
It verifies ordering, continuation, first-page compatibility and unchanged
selected checkpoint versions. Fresh PostgreSQL execution and hosted CI are
required for this candidate. No production registration, scheduling, cross-tenant
enumeration, schema change or public API. Numerical performance remains
NOT_EVALUATED under #1128. RELEASE_NO_GO.
