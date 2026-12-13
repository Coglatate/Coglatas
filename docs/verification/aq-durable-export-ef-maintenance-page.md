# Native tenant maintenance page composition

The inactive EF page runner connects the single-tenant maintenance cycle to
the native PostgreSQL discovery and requester maintenance adapters. The host
must independently authorize and open a fresh, non-pooled tenant discovery
context and a fresh tenant-bound context for each exact requester. Known
unavailable tenant authority yields no page; unavailable requester authority
yields the dispatcher's null per-scope receipt. An ID, cursor, tenant state or
database context by itself does not confer maintenance or source authority.

The runner validates page bounds and continuations before acquiring contexts.
It rejects platform or mismatched tenant contexts, non-PostgreSQL contexts,
tracked entities, enclosing transactions, discovery-context reuse and
requester-context reuse within a page. It checks active tenant state before
discovery, before each opened requester pass and after dispatch. Authority
is established at the host's acquisition boundary, not an atomic lease or
guarantee against later revocation.

Each requester pass composes the existing reconciliation, locked retirement
inventory, cleanup sweep and health read with the explicitly supplied trusted
claim storage. Requester contexts are disposed before moving to another
requester; the discovery context is disposed before the page is acknowledged.
Cancellation, malformed factory responses and unknown infrastructure failures
propagate. Loss of active tenant state after a page produces no acknowledgement,
not proof of rollback. Earlier durable state remains recoverable.

A native PostgreSQL fixture exercises denial at both authority levels,
wrong-tenant and aliased context rejection, real expiry reconciliation,
queue health, context disposal and continuation completion. An additional
unit regression checks invalid bounds, mismatched cursors and pre-cancellation
before context acquisition. Existing native dispatch coverage is unchanged.

A production maintenance identity/authorization factory, qualified shared
storage or explicit single-host topology, registration and activation remain
separate. This change neither creates a user session nor grants source access,
adds routes, changes schemas, enables enrollment or makes a release decision.
