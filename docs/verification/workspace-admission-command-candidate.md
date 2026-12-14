# Integrated manual admission command candidate

Status: **ISOLATED / NOT_REGISTERED / RELEASE_NO_GO**.

This combined candidate contains #3025 and #3038 at pinned revisions, plus
a real Application command owner and an opt-in PostgreSQL adapter. It does
not land either predecessor; do not merge both the combined and component
changes independently.

The issuance command captures the current server actor and scoped Tenant,
validates bounded settings and generates an opaque credential. Within a
fresh PostgreSQL transaction, the adapter reads current authority through
an explicitly transaction-bound contract, checks the shared policy and
inserts the link and unique hash mapping together. Only a committed result
can expose the raw credential to the issuing caller; default serialization
does not include it. The applicant submits only a token. Its hash resolves
a link in the current Tenant, the store locks that exact link, rereads
current facts, checks applicant eligibility and duplicates, and atomically
reserves capacity with a Pending request. No client-supplied Workspace,
applicant ID or link version is used in this submission command. Revocation
uses the same scoped link lock and a fresh manager authority read, then
checks the supplied expected version before committing terminal revocation.

At the earlier isolated command checkpoint, the current-facts adapter
was a synthetic test contract and the store recorded review decisions only.
The combined successor uses AppDbContextWorkspaceAdmissionAuthority for
actual account/session, Tenant and Workspace membership facts, and the
required AppDbContext review effects adapter stages canonical membership,
grant/review audits and authorization Outbox events on approval. Rejection
stages a review audit only. A refusal or save failure aborts the whole
transaction. The verified-identity evidence remains a synthetic fixture
behind a required source contract; production identity evidence and
complete writer lock-order qualification are still missing. Neither store
is registered. The production schema, runtime RLS, rate limits, endpoints,
routing, automatic admission and activation remain held.

A null response is deliberately not a guarantee that no write occurred:
the caller may change context after a durable commit. A lost issuance
response must be handled through authorized recovery/revocation, not
automatic retry or token retrieval. Provider exceptions propagate without
returning credentials. The read-projection successor shares the same current-facts and scoped
transaction contract.

Five real PostgreSQL test cases exercise hash-only issuance, token-resolved
submission, duplicate and cross-Tenant denial, absent/invalid authority,
last-slot concurrent submissions, issuance rollback, revocation and expiry.
The synthetic facts adapter asserts that it is called inside the current
transaction; it is not evidence for real authority locking.

## Bounded manual batch decision

The candidate uses an all-or-nothing batch of 1–50 distinct request IDs.
All link rows are acquired in deterministic ID order, then exact scoped
request rows identify all participants. Approval acquires every required
account, manager session and Tenant identity lock before the exclusive
Workspace save fence; current manager and applicant facts are evaluated
afterwards. Approval also requires current
applicant facts (active account/Tenant identity, verified identity, no
existing Workspace membership), with no online applicant session
requirement. Rejection does not require an eligible applicant. A stale,
foreign, self-review, expired, revoked or ineligible item prevents saving
any decision. All transitions and required review effects are evaluated
before one SaveChanges and commit. The combined approval stages ordinary
Member, canonical General, grant and review audits and Outbox invalidations;
rejection stages review audit only. There is no partial success, capacity
change, elevated role or session grant. The host must qualify a
consistent lock order against existing account/membership writers before
runtime registration. The all-or-nothing behavior and 50-item bound are
proposals, not approved public API semantics.

The new tests cover committed batch approval, invalid-last-item rollback,
current applicant eligibility denial and rejection, plus invalid shape.
