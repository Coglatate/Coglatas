# Admission approval and canonical membership effects qualification

Status: **UNREGISTERED / RELEASE_NO_GO**.

This qualification candidate includes pinned #3041 and #3043 changes.
It introduces a required transaction-local review effects contract and
an AppDbContext implementation. The review command stages every validated
domain transition, then calls the required effects adapter before its
single SaveChanges and Commit. Any refused stage or exception aborts
the transaction. There is no optional no-op production fallback.
Approval additionally refuses duplicate applicant IDs across links.
The AppDbContext adapter stages the ordinary Member, canonical general
participant, required grant audit, transactional invalidation and a
review audit. Rejection stages only a review audit. No credentials,
email addresses or display names enter audit metadata.

The provider qualification uses the existing production AppDbContext
with a test-only EF model customizer that adds the admission model.
The existing migrations are applied with the normal production model;
the three candidate admission tables are created separately in the
isolated test database from the isolated admission EF model. Neither
production migrations nor the production AppDbContext model are changed.
This proves transaction composition with actual membership entities
without proposing an unreviewed production migration.

The connected AppDbContext authority adapter locks current account,
session, Tenant, TenantUser, Workspace and WorkspaceMember rows and
checks actual account generation, session validity and scoped memberships.
The required verified-identity source remains a separate interface; the
combined tests use synthetic verification evidence, not synthetic current
account or membership facts. There is no approved production verified
identity source. Complete lock-order qualification against other writers,
production FK/RLS and migration/snapshot coverage, credential transport,
endpoints and runtime acceptance remain required. Do not register either provider or effects adapter.
The old isolated provider tests supply an explicit synthetic effects
adapter only for testing decisions. Do not land this combined candidate
and its predecessor changes independently.

Three new combined PostgreSQL scenarios exercise issued-token submission
and two-member approval, rollback of the request decisions and all
membership effects on a required audit save failure, and current identity
denial followed by rejection and session revocation. No tests have yet
executed on this candidate.

## Parent constraint and draft RLS qualification

The opt-in model now binds links to canonical Tenant and composite
Workspace identity, issuer/revoker to existing User rows, and requests
to applicant/reviewer User rows. The isolated schema preparation applies
matching named native constraints after the normal migrations; no
historical physical catalogue or parent table is modified.

Two provider tests exercise actual constraint failures and a non-owner,
non-bypass fixture role across two distinct Tenants on all three candidate
tables, including absent context, same-Tenant visibility/write, foreign
row updates, denied cross-Tenant inserts, immutable credential privilege,
and local-context reset. This is draft Tenant-column isolation evidence
only. Per-operation applicant/manager authorization, runtime role/context
binding, product migrations and versioned physical relation inventory
are still unqualified. Existing product RLS is not enabled or changed.
