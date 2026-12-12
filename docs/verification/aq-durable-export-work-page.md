# Inactive durable export work-page orchestration

One explicitly authorized maintenance caller can connect pending-work keyset
discovery to bounded, sequential attempts. The entire page is validated
before any scope is opened: page size, scope, retry policy, UTC timestamp
precision, strict expiry/ID ordering and unique request identities. A
continuation is exclusive and cannot repeat the same request even with a
different expiry. A page contains at most 100 candidates.

The host-supplied scope factory must open a fresh isolated unit of work
for each request, bind the actual request identity and use the existing
FeedbackExportWorkExecutor and current source/session authorization. Each
scope is awaited and disposed before the next is opened. Discovery, factory
construction and a supplied requester identifier do not grant authority.
The existing session-bound source cannot be silently impersonated in a
background worker. No production factory, dependency registration, scheduler
or cross-tenant enumeration is introduced.

Each selected request receives at most one attempt in this invocation.
Known outcomes are counted separately, including Unavailable, Contended,
RetryQueued, and NoEligibleWork. None of these prevents later candidates
from being visited. Counts are observations, not a grant or durable delivery
receipt. Full pages return the last position as a continuation. Subsequent
sweeps start from the beginning and re-read eligibility; no durable cursor,
retry delay policy or automatic fairness guarantee is established.

Cancellation, an unknown outcome, an unexpected exception, or a scope
disposal failure aborts without acknowledging a page. Prior durable
transitions are not rolled back; they are reconciled through existing
checkpoints and claims on subsequent fresh scopes. Do not infer that the
absence of a returned receipt means no work committed.

Unit tests cover whole-page validation, all known outcomes, sequential
disposal, cancellation, invalid outcome and uncertain exception propagation.
A native PostgreSQL regression composes actual discovery, separate EF
attempt scopes and the existing executor with a synthetic authorized
source/storage double. It covers denial, later work, retry, a fresh sweep,
unchanged denied state and complete reservation sets. This is not proof of
production background authority, scheduling, physical storage durability
or numerical performance. Fresh hosted execution remains required.
No schema migration, API, activation or Main write. RELEASE_NO_GO.
