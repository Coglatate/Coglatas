# Inactive durable export queue health

A future authorized maintenance caller can read aggregate counts for one active
tenant and one requester. The query includes only initialized execution
checkpoints and projects counts, not request, user, presentation or artifact
identities. The caller must establish maintenance authority independently.
Invalid/absent scope and empty scope both return zero counts.

All counts use one clock sample (UTC, PostgreSQL microsecond precision) and one
database statement. Each enrolled checkpoint belongs to exactly one bucket:

- Terminal: persisted Failed, Cancelled, Revoked or Expired.
- Future transition: a nonterminal checkpoint whose recorded transition is
  later than the sampled time.
- Expiry due: a remaining nonterminal request with expiry at or before the
  sampled time. Expiry has precedence over retry exhaustion.
- Live building: an unexpired Building checkpoint with a live claim lease.
- Ready: an unexpired Ready checkpoint; not evidence of delivery authority.
- Queued eligible: unexpired Queued work below the supplied retry limit.
- Recovery eligible: unexpired Building work with an elapsed lease and
  remaining attempts.
- Attempts exhausted: unexpired queued/recoverable work at or above the limit.

Queued eligible and recovery eligible describe scheduling candidates, not
authorization, claim ownership, or a guarantee of successful processing.
Current committed state may change after observation. Expiry due and attempts
exhausted are observations only; the existing reconciliation adapter still
takes a request lock and validates the version and current time. No enrollment,
transition, storage access, identity export, or mutation occurs in this read.

The native regression uses actual enrolled and legacy records; compares the
eligible counts with pending-work selection; exercises lease and request
deadline equality, retry limit changes, future transitions and scope rejection;
and compares the aggregate before/after existing reconciliation. It verifies
that observation does not change selected checkpoint versions.

No production registration, scheduler, meter/listener, alert delivery, HTTP
route, schema migration or release activation is introduced. Native execution
and hosted qualification are required for this candidate. Numerical performance
remains NOT_EVALUATED under #1128. RELEASE_NO_GO.
