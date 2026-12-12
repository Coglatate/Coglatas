# Inactive durable export maintenance pass

A future authorized maintenance caller may perform one bounded checkpoint
reconciliation, one bounded retired-claim cleanup page, and a queue-health
read, in that order. Each limit is independently 1–100. All supplied bounds
and the optional cleanup continuation are validated before reconciliation.
Impossible reconciliation receipt counts abort the subsequent stages.

The caller must establish tenant/requester maintenance authority, use a
dedicated unit of work without an enclosing transaction, and supply the
approved retry policy and the existing coordinated storage adapter. This
composition does not run export attempts, grant source access, impersonate
a requester, enumerate tenants, or register a scheduler or endpoint.

Reconciliation commits individual expiry or attempt-exhaustion transitions.
Cleanup then discovers persisted retired claims and revalidates each through
the locked inventory and sealed storage boundary. The final health observation
is independent of physical byte reclamation. A known cleanup failure remains
visible; without-error includes a no-op. The result is not an atomic snapshot,
a grant, or a confirmed deletion receipt. Concurrent state can change between
the three stages.

Cancellation or unexpected exceptions propagate without acknowledging a pass;
earlier committed transitions and sealed artifacts are not rolled back.
Reconciliation can revisit pending maintenance; retained reservations allow
cleanup replay. Newly retired claims behind an earlier cleanup continuation
are revisited by a future sweep beginning without a cursor. No durable cursor,
automatic fairness or scheduling policy is added.

The native regression composes real PostgreSQL reconciliation, locked
retirement inventory, Linux local storage and health counts. It exercises
bounded expiry, exhausted claim retirement, live lease and queued protection,
legacy exclusion, wrong scope, restart replay, permanent sealing and retained
metadata. Unit tests exercise validation before side effects and invalid
reconciliation receipts. Volatile Linux storage does not qualify power-loss
durability or production storage. Fresh native and hosted CI evidence is
required. No production activation, schema change, numerical performance
claim or Main write. RELEASE_NO_GO.
