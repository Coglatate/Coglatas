# Workspace admission membership staging candidate

Status: **UNREGISTERED / NOT_AN_AUTHORIZATION_BOUNDARY / RELEASE_NO_GO**.

This independent slice bridges a future qualified admission approval
transaction to the existing production AppDbContext membership machinery.
It does not add an admission migration, route or registration. The caller
must own the exact same PostgreSQL transaction and prove/lock the current
approved request, current manager and independently verified applicant facts.
The intent is server-owned data, not an HTTP request or proof of approval.

The staging helper requires a current non-platform Tenant and session,
active Owner/Admin membership, active scoped Workspace and Tenant identity
for every selected applicant. It rejects duplicate request/applicant
identities, any existing Workspace relationship (including inactive rows),
and historic canonical general participants. It requires an existing
canonical non-archived WorkspaceGeneral; unlike legacy compatibility in
other flows, it refuses to silently skip or reconstruct a missing general.

For each applicant it stages the ordinary Member via WorkspaceRepository,
invokes the existing WorkspaceGeneralMembershipSynchronizer, stages a
required security audit through DbAuditLogger, and uses the existing
AuthorizationStateChangePublisher and TransactionalOutbox. All collaborators
use the caller's exact AppDbContext. It never saves, commits, dispatches an
event, creates a session or mutates Tenant membership. Any false or exception
requires the enclosing approval command to abort and discard its context.
The audit action uses the existing required security audit failure behavior.
The metadata contains only request and affected user identity.

The reads are defense-in-depth, not a substitute for a qualified lock order,
current verified identity provider, and RLS/runtime authority. This candidate
must not be injected into a public endpoint or used by itself to accept an
arbitrary request ID. Future combined command work must stage the request
decision and membership effects together, define duplicate-applicant and
recovery semantics, prove the canonical lock order against existing writers
and require transaction rollback on every failed stage. No direct grant
through a link or a review-only result is permitted.

The provider tests use the migrated actual AppDbContext in synthetic
temporary PostgreSQL databases. They exercise caller-controlled commit and
rollback, no save by the helper, canonical participant and audit/outbox
effects, and denial before staging. Passing these tests does not qualify
the complete admission transaction, real verified identity, RLS, or release.
