# Inactive scoped durable export cleanup sweep

A future authorized maintenance caller may compose retired-claim discovery,
locked retirement inventory and claim-sealed storage cleanup for one tenant
and requester. One invocation handles a single page of 1–100 candidates.
The entire returned page must be in scope, strictly ordered and within the
requested bound before any retirement or storage call. Each candidate is
independently revalidated by the existing cleanup inventory; discovery alone
never authorizes storage access.

The receipt reports selected candidates, calls returning without error and
calls returning a known failure. A no-op when retirement proof is unavailable
counts as without error, not as confirmed byte deletion. A full page returns
the last candidate as an exclusive continuation. A short page ends this
pass; a full final page is followed by an empty page. Known storage failures
do not prevent later claims from being visited. A later sweep starts without
a cursor and can rediscover failures, successful cleanups and concurrent
retirements behind the preceding cursor. Storage must remain idempotent.

Cancellation and unexpected exceptions propagate, with no page receipt.
Previously completed storage operations are not rolled back; retained
reservations and the existing durable seal allow safe replay. No checkpoint,
reservation or completion metadata is changed. No durable success watermark
is created. The result is internal maintenance evidence, not an external
authorization or deletion receipt.

The native regression composes real PostgreSQL discovery and retirement
inventory with a recording storage double. It checks expired-lease and Ready
protection, page continuation, known failure and restart replay, wrong scope,
unchanged checkpoint versions and all retained reservations. Separate unit
tests check full-page validation and cancellation before acknowledgment.
The existing filesystem qualification remains separate; the new test does
not establish physical storage durability.

No production registration, scheduler, cross-tenant enumeration, HTTP
operation or schema migration is introduced. The caller must establish
maintenance authority separately. Exact native and hosted qualification
remain required. Numerical performance remains NOT_EVALUATED under #1128.
RELEASE_NO_GO.
