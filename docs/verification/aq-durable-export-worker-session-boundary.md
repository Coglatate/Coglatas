# Durable export worker session boundary qualification

The inactive worker is not a background authority provider. Its real work
source requires a current persisted session, tenant membership, presentation
access, export capability and canonical source fingerprint. A queued request,
tenant scope and requester identifier cannot establish that authority.

The new hosted regression enrolls work through the existing authenticated
Test-only HTTP composition. Separate dependency-injection scopes exercise
absence of an HTTP caller, matching actor claims without a session, an
unknown session and an explicitly revoked persisted session. Test principals
are constructed solely as negative controls; no production principal creation
or impersonation mechanism is introduced. Every negative checks the real work
source and executor, with unchanged queue version, transition time, attempt
count and claim/completion identity, and no reserved artifacts.

After a fresh genuine HTTP login, the same request must complete once via the
existing authenticated fixture attempt, producing exactly four reservations
without granting delivery authority. This is a regression against the current
session-bound execution contract, not a design or approval for a production
background identity. No product code, route, migration, registration, scheduler
or numerical gate changes. Fresh native PostgreSQL and hosted CI execution are
required before integration. RELEASE_NO_GO.
