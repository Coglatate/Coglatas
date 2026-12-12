# Tenant-scoped durable export maintenance discovery

The existing maintenance pass requires a known tenant/requester. The new
internal discovery adapter returns a bounded, distinct page of requester
identities for one active tenant when durable checkpoint reconciliation or
retired-claim cleanup may be needed. It uses the existing execution and
reservation metadata, without reading feedback source content or artifacts.

- The database context must already be tenant-bound; missing or mismatched
  scope yields an empty page. This is not proof of caller authorization.
- Checkpoint candidates follow the existing expiry, attempt exhaustion and
  lease rules. Legacy exports and a Ready execution's current completed
  manifest are excluded from cleanup discovery.
- Distinct requester ordering is ascending by identity, with an exclusive
  tenant/retry-policy-bound continuation and a page limit of 1–100.
- Each page observes fresh state. Newly eligible scopes behind a cursor
  require a later sweep from the beginning. Retained retired reservations can
  be rediscovered even after bytes have been sealed/deleted.
- No global tenant enumeration, requester impersonation, source access,
  mutation, production registration or scheduler authority is introduced.
  An authorized maintenance caller must separately establish its authority
  and use the existing locked reconciliation/cleanup boundaries.
- The native regression covers distinct scope pagination, expired and
  exhausted work, retired claims, live leases, Ready completion protection,
  legacy rows, wrong scope and retry-bound continuation validation.

This is an implementation slice. No local execution, production deployment,
release approval or numerical performance claim is made. Hosted feature CI
must qualify the candidate.
