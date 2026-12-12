# Session-bound durable export work runner

`FeedbackExportSessionWorkRunner` is a reusable Web-host composition of the
existing authorized anchor lookup, PostgreSQL pending-work page and fenced
export executor. It is registered only in the existing isolated Test runtime.
There is no new production registration, endpoint, background scheduler,
schema, or enrollment behavior.

The runner requires the actual live HTTP request and authenticated tenant,
requester and session. It resolves the anchor through the existing protected
stored-export lookup, rejects missing or legacy anchors, binds cancellation to
the HTTP request lifetime, and disallows concurrent pages on the same scoped
runner. Lease, retry and page bounds are explicit host inputs, not posted
authority. The existing page validates continuations against scope and policy.

Each selected request obtains a fresh async DI scope and database context;
the ambient caller must still match the original HTTP request. The runner
sets only the validated tenant, never a synthesized principal or session.
The existing executor rechecks persisted authorization and fenced claim state.
Scopes are disposed sequentially. A final protected anchor lookup precedes
receipt publication. The returned internal receipt is not a public response
DTO or a delivery grant. Cancellation or a lost authorization boundary does
not undo previously committed attempts.

The hosted regression exercises the actual registered service, missing request
context, wrong anchor, bounded page continuation, cancellation exclusion,
empty replay, durable ready states and absence of grants. It uses the existing
synthetic Kestrel/PostgreSQL Test host. Fresh hosted CI is required; no local
execution is claimed. Session-independent authority, production activation,
storage topology, rollout compatibility and release acceptance remain separate.
