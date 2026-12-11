# Bounded tenant durable export maintenance dispatch

The inactive dispatcher connects tenant-scoped maintenance discovery to the
existing checkpoint reconciliation, retired-claim cleanup and queue-health pass.
It visits at most 100 requester scopes per invocation, with independently
bounded reconciliation and cleanup pages (1–100 each).

A host-supplied factory must establish maintenance authority for every scope
and provide a fresh async-disposable unit of work. Known unavailable scopes
have no receipt and do not block later scopes. Discovery, a requester ID and
a continuation never authorize feedback source reads or impersonation.

The complete discovered page is validated before opening any scope.
A full cleanup page preserves its claim continuation and stops before later
requesters. The next invocation reopens and reauthorizes the same scope;
an exclusive requester continuation advances only after cleanup reaches its
end. This prevents permanently retained early reservation rows from causing
every bounded pass to repeat the first cleanup page. Earlier/newly retired
claims behind a cursor are revisited by later sweeps from the beginning.
Reconciliation can also require another sweep; no fairness or timing guarantee.

Each scope is disposed before advancing. Invalid receipts or non-advancing
continuations, cancellation, scope disposal failure and unknown errors abort
without acknowledging the dispatcher page. Earlier durable transitions and
sealed artifacts remain recoverable; an absent receipt does not mean no work
committed. Cleanup failures remain visible, not inferred to be byte deletion.

Five unit regressions and a native PostgreSQL/Linux claim-storage regression
cover validation, continuation resumption, denied scope, cancellation,
unknown errors, actual expiry, byte cleanup, active lease protection and
retained metadata. The native factory has only synthetic fixture authority.
No scheduler, production registration, new HTTP route, durable cursor,
cross-tenant enumeration, background source authorization, or schema change.
Fresh hosted implementation CI is required.

The dispatcher additionally validates every returned queue-health partition
using the shared overflow-safe contract, even for a host-supplied scope.
A malformed partition aborts without acknowledging the page or visiting
later requesters; already committed maintenance remains recoverable. A
regression covers invalid partitions and valid observations across scopes.
