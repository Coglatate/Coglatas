# Workspace admission: manual review domain candidate

Status: **DOMAIN_AND_ISOLATED_STORE_CANDIDATE / NOT_WIRED / RELEASE_NO_GO**.

The member-onboarding program preserves the existing recipient-bound, one-time
Invite workflow. A separate reusable link is proposed for collecting requests
for one Workspace. QR codes will represent the same link, not a grant or an
alternative authentication mechanism. This candidate introduces no routes,
production database mappings, credentials, sessions, membership writes or feature
activation. The explicitly configured EF Core candidate model is used only by
the isolated PostgreSQL verification context.

## Candidate rules

- Each link has an immutable identity, Tenant, Workspace and issuer.
- The initial slice proposes ordinary Workspace Member only. No Tenant, Group,
  System or elevated Workspace role is inferred from possession of a link.
- Limits in this candidate are one through 500 accepted submission records and
  a strictly positive validity period of at most 30 days. These conservative
  bounds are design choices subject to specification review, not a new
  production default or release policy.
- A successful submission reserves one slot and creates a Pending review
  record. Rejection does not release the slot. Requests are not memberships.
- Manual review may record Approved or Rejected once under the same current,
  unrevoked, unexpired link. A full link may still have its requests reviewed.
  Self-review and stale versions fail. Approval alone grants no access.
- Expiry is exclusive. Revocation is terminal, blocks further submissions
  and pending reviews, and does not revoke existing memberships. Expired and
  revoked pending records will need a safe read projection and cleanup policy.
- Time is supplied by the host; stored timestamps are normalized to UTC.

## Mandatory prerequisites before wiring

1. Ratify the public behavior and private specification mapping. Confirm the
   allowed actor, applicant identity, decision window, link limits, request
   uniqueness, cancellation and error disclosure policy. Do not copy private
   specification text into this repository.
2. Use a separate high-entropy link credential, storing only its hash, with
   issuance-only delivery, revocation and bounded rate limits. Never put raw
   credentials in audit records, logs, lists, browser storage or diagnostics.
   Resolve resource identity on the server, not from client-selected IDs.
3. Authenticate the applicant and prove the required verified identity and
   eligibility. The existing invite-only registration is unchanged; a new
   account enrollment or SSO path requires its own qualification. Link
   possession and a claimed email/domain do not prove identity.
4. Recheck current persisted issuer/reviewer authority and active Tenant,
   Workspace and applicant status on every protected operation. Scope equality
   and the domain's version checks are not authorization. Use existing
   response disclosure rules for absent and inaccessible resources.
5. Map separate link/request records, scoped uniqueness and indexes with a
   reviewed migration. Require a unique scoped link/applicant identity and
   atomic conditional link update plus request insertion in one transaction.
   A duplicate, stale version, rollback or concurrent losing attempt must not
   consume a slot. The domain object alone does not enforce database uniqueness.
6. Review and provision through canonical server-owned membership authority;
   do not elevate or reactivate an existing membership implicitly. Recheck the
   link and review prerequisites in the same transaction as any eventual grant,
   with audit and authorization invalidation. No direct membership or session
   effects may be introduced by the domain transition itself.
7. Add real PostgreSQL concurrent capacity, duplicate, rollback, review versus
   revoke/expiry and tenant-isolation tests, then actual API, CSRF, anonymous,
   authenticated-denial, rate-limit, browser and mobile coverage. Treat
   unavailable protected runtime evidence as a release blocker, not a pass.

The isolated domain tests qualify local state transitions only after execution.
Existing invitation and CSV work remains independently tracked in #3003,
#3019 and #3024. Neither the candidate code nor passing domain tests authorize
public admission or a release.

## Isolated persistence candidate

The new model is opt-in; it is not discovered by AppDbContext's configuration
scan. Scoped composite keys and the composite request-to-link foreign key
prevent mismatched link identity, while a unique scoped link/applicant index
and check constraints enforce local record invariants. The production
Tenant/Workspace/User foreign keys, credential hashes, query filters, RLS
inventory and migration/snapshot remain unimplemented.

The PostgreSQL store uses a fresh context and one read-committed transaction
per write. Submission, review and revocation acquire the same scoped link
row lock. Submission checks duplicate request/applicant identity, calls the
domain transition and commits the capacity increment and pending record
together. Domain refusals return no success; provider/save exceptions
propagate and transaction disposal rolls back. The clock is read only after
the lock and required reads. Review records no membership grant.
This candidate is not an authorization boundary and must not be registered
in runtime DI or exposed to user-controlled requests.

Seven provider test methods cover persisted scope and versions, observed concurrent last-slot contention, failed-insert rollback, waiting review versus committed revocation, expiry while waiting, terminal revocation, and independent database uniqueness/foreign-key rejection.

Provider tests create their own empty temporary database and explicit EF model,
not the production AppDbContext. They must observe real PostgreSQL execution
before any claim about concurrency/rollback; passing does not qualify a
production migration, current-actor authority, identity verification, or
admission activation.

## First provider execution and repair

Candidate `47b36adba8d188238b5e57066ba41cb5266702ec` ran all 14 domain cases
successfully and passed six of seven named real PostgreSQL cases in
[build-test](https://github.com/Coglatate/Coglatas/actions/runs/49213823970/job/151401018999).
The waiting-review test failed in its own cleanup: Npgsql rejected a second
rollback after the lock owner's transaction had already committed. The
review outcome and persisted-state assertions were not reached; this case is
not accepted as a pass. The repair tracks successful commit explicitly and
retains the lock observation, review outcome, and persisted-state assertions.
[InspectCode](https://github.com/Coglatate/Coglatas/actions/runs/49213823970/job/151401019098)
reported three changed-file warnings. Shared scalar constructors now serve
both domain creation and EF materialization, and the test clock follows the
private field naming rule. No warning suppressions, timeout increases,
assertion removals or quality-gate changes. Fresh exact-head execution is
required for all domain/provider tests and the static analysis gate.
