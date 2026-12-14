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

The current-facts adapter is deliberately an interface, not a production
implementation. It must lock the required account/session, Tenant,
Workspace, membership and verified identity facts in a qualified order
until commit. Tests use synthetic authority; they cannot prove the real
authority or identity provider. The existing isolated store remains a
provider-level qualification path, not a second runtime command owner.
Neither store is registered. No production schema, foreign keys to actual
identity entities, RLS, rate limits, audit, endpoint, routing, automatic
admission or membership provisioning is added. The candidate still needs
approved semantics and production qualification.

A null response is deliberately not a guarantee that no write occurred:
the caller may change context after a durable commit. A lost issuance
response must be handled through authorized recovery/revocation, not
automatic retry or token retrieval. Provider exceptions propagate without
returning credentials. The subsequent read-projection commands must share the same current-facts
and scoped transaction contract.

Five real PostgreSQL test cases exercise hash-only issuance, token-resolved
submission, duplicate and cross-Tenant denial, absent/invalid authority,
last-slot concurrent submissions, issuance rollback, revocation and expiry.
The synthetic facts adapter asserts that it is called inside the current
transaction; it is not evidence for real authority locking.

## Bounded manual batch decision

The candidate uses an all-or-nothing batch of 1–50 distinct request IDs.
All link rows are acquired in deterministic ID order, then current manager
facts and exact request rows are resolved. Approval also requires current
applicant facts (active account/Tenant identity, verified identity, no
existing Workspace membership), with no online applicant session
requirement. Rejection does not require an eligible applicant. A stale,
foreign, self-review, expired, revoked or ineligible item prevents saving
any decision. All transitions are evaluated before one SaveChanges and
commit; no partial success, capacity change, role change, membership
provisioning or session grant is returned. The host must qualify a
consistent lock order against existing account/membership writers before
runtime registration. The all-or-nothing behavior and 50-item bound are
proposals, not approved public API semantics.

The new tests cover committed batch approval, invalid-last-item rollback,
current applicant eligibility denial and rejection, plus invalid shape.
