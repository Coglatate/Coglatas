# Explicit durable export maintenance hosting

The opt-in Web host composition connects the admitted maintenance cycle,
PostgreSQL page runner, exact authority context factory and cancellable
worker. It is not called by the default application startup.

The host must deliberately provide one maintenance authority evaluator,
one trusted claim-storage provider, one clock, dedicated PostgreSQL
context options, a single tenant's bounded maintenance policy, and the
worker interval. Registration rejects missing or ambiguous dependencies,
invalid policy and duplicate hosted-service registration. The host must
retain sole ownership of the registration and must not substitute general
file deletion or an ordinary request identity for the maintenance boundary.

A singleton worker acquires a fresh asynchronous DI scope for each page.
The page resolves its authority, clock and claim storage inside that scope,
creates the exact-authority context factory and native page runner, and
disposes the scope before returning a receipt. Unknown failures and
cancellation propagate. No source authority is created, no tenant is
enumerated and no user principal or session is synthesized.

The new tests exercise rejected registration, ambiguity and duplicate
worker factories, asynchronous dependency disposal after denial and stop,
and real PostgreSQL expiry through the explicitly registered hosted worker.
The native fixture has synthetic authority only. No production authority
policy, deployment/storage topology approval, production registration,
enrollment activation, schema change, public route or release decision is
included. Fresh hosted implementation CI is required.
