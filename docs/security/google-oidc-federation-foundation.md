# Google OIDC federation foundation (draft implementation)

Status: **Application and PostgreSQL persistence candidate; not enabled or release-qualified.**

## Outcome and boundaries

The school owns and approves its Google Workspace OAuth client. Coglatas
does not collect or issue the end user's Google password or a second login
username. The initial pilot uses invitation-backed just-in-time (JIT) user
creation. A stable internal User UUID remains the owner of all existing data,
memberships and authorizations. The external global identity key is canonical
issuer plus opaque, case-sensitive subject; email is neither a login key for
federation nor sufficient authority to link an existing user.

This change adds an internal adapter contract, Google-specific admission checks,
a transactional Application use case, and a PostgreSQL-specific persistence
adapter, migrations and session provenance validation. There is no public route, registered federation provider,
UI button, new dependency or production activation. The repository is deliberately
not registered in production DI until the host and session lifecycle integration
are qualified. An unconfigured use case fails closed. Existing Cookie
authentication, password accounts, authorization, and session revocation remain
available.

## First supported flow

1. The browser chooses a server-resolved, enabled Tenant connection. The host
   challenges the registered Google OIDC scheme; it does not accept client-
   selected authority, discovery endpoints, redirect URLs or claims.
2. The standard ASP.NET Core OIDC handler performs Authorization Code + PKCE,
   signature/JWKS, issuer, audience, expiry, nonce, state and browser correlation
   validation. It rejects ambiguous/duplicate claims or multi-audience tokens;
   when present, authorized party must identify the exact client. Challenge
   state binds the selected connection ID and current revision and an optional
   short-lived invite reference to the browser. Claims are not accepted in a JSON request.
3. The application reads current connection configuration, checks the exact
   Google issuer/client/verified hosted-domain/verified email, and resolves
   the global external identity by issuer and subject.
4. A linked active account must have an active membership in the connection's
   Tenant. The initial candidate permits ordinary system-role accounts only;
   privileged/staff-role federation requires a separately reviewed policy.
   A changed email does not relink or overwrite an account.
5. A new subject needs a valid, unused invite whose Tenant and normalized
   email match the verified identity. Existing email collisions fail closed;
   they are not account linking. A new ordinary User has no local credential.
   The existing invite workflow owns membership and Workspace role grants.
   It never promotes a Workspace role to Tenant or platform authority.
6. User creation, link creation, invite consumption, membership, audit and
   session issuance share the existing database unit of work. The host issues
   the canonical Coglatas cookie only after success. Never use provider claims
   as application roles, or write provider tokens to the canonical cookie.

The local PasswordHash field is currently a required string. Empty means no
credential in this candidate; password login equalizes its rejection cost and
does not mutate lockout state for those users. Password change and the legacy
invite path cannot establish a local password on those accounts. A later
credential-model migration can represent absence structurally. Existing
credential-bearing users remain unchanged.

## Production persistence and concurrency requirements

- A global external account table with immutable issuer/subject/user ownership,
  exact ordinal subject comparison, unique issuer/subject constraint, and
  restrictive User foreign key. An external identity is never owned by a Tenant.
- A tenant-scoped provider connection table or authoritative configuration
  repository with stable connection ID, enabled state, approved issuer/client,
  explicit hosted-domain allowlist and secret reference. No secret value in a
  public DTO, DB audit metadata or repository. Rotating a client does not change
  the global account key.
- Lock/recheck current connection and serialize the external identity key even
  before the first link exists; align lock ordering with account, invite,
  membership and administrative revocation. Repository writes must not commit
  independently. DB uniqueness conflicts (including email collisions with
  legacy registration) must roll back all mutations and produce a safe denial,
  with no orphan user or consumed invite. Prove on migrated PostgreSQL, not just
  the in-memory test doubles.
- A provider-disabled or school-deprovisioned user must not regain authority
  through old sessions. Define connection/identity session provenance and
  revocation, bounded reauthentication and fail-closed lifecycle behavior.
  Existing local cookie revocation alone does not establish Google suspension
  propagation. Test concurrent disable/revoke and session issuance.
- Deny ordinary sign-in for inactive users or missing/suspended memberships.
  Never infer Teacher, Staff, TenantAdmin or PlatformAdmin from email, hosted
  domain or external claims. A later reviewed migration/linking flow requires
  recent authentication of the existing account and proof of the new identity;
  it cannot silently match email. Define unlink/recovery and last-credential
  rules before enabling that flow.

## Persistence candidate

Migration `20261208100000_AddFederatedIdentityPersistence` creates two
SQL-managed relations following the existing Task source-policy persistence
precedent. That migration does not modify the EF model snapshot or seed credentials.

| Relation | Ownership | Key and constraints |
| --- | --- | --- |
| `federated_identity_connections` | Tenant-specific configuration | UUID, restrictive Tenant FK, exact issuer/client, nonempty domain allowlist, disabled by default |
| `federated_identity_links` | Global external identity | C-collated issuer/subject primary key, deferred User FK, immutable ownership |

The repository requires the caller-owned PostgreSQL transaction, locks current
connection and active Tenant rows, acquires a namespaced transaction-scoped
advisory lock even for a missing identity key, and locks the current active
Tenant membership before returning-user session issuance. The deferred User FK
allows the link and the EF-tracked new User to be committed together. Known
identity/email uniqueness failures are denied after transaction rollback; no
email-based linking is attempted. Unrelated persistence failures propagate.
The application operation must not run inside an externally owned transaction.

The down migration refuses to discard populated identity or configuration
relations. Account-link reassignment and deletion are not exposed; a future
reviewed unlink, privacy/retention, and recovery workflow must define lifecycle
authority before enabling such mutations. The relation inventory changes are
exact structural additions, not a product RLS or restricted-role approval.

The added real-PostgreSQL test candidates cover same-subject first-use races,
different-subject email collisions, transaction rollback on session-write failure,
disabled connections, concurrent membership suspension, transaction enforcement,
ordinal subject comparison, and database ownership guards. No test has been
executed in the authoring runtime.

## Session provenance and revocation candidate

Migration `20261208110000_BindFederatedSessionsToConnectionRevision` adds nullable
session provenance fields and a connection revision. The EF model and snapshot
describe the four session fields and connection index; SQL owns the relational
integrity and lifecycle guards. The session foreign keys bind the connection and
the exact external identity owner. All fields must be absent for a local session
or complete for a federated session.

- Successful JIT and returning sign-in bind the new session to the admitted
  connection ID, revision, issuer and subject.
- Changing connection policy (including disabling/re-enabling it, client ID,
  issuer or hosted domains) rotates the revision. An old challenge or session
  cannot regain validity when the connection is re-enabled.
- The session validator reads current connection, external identity, user and
  originating Tenant membership authority, even on a request without a selected
  Tenant. An absent federation repository denies a bound session.
- PostgreSQL revokes sessions on loss of the originating active membership or
  active Tenant, so reactivation does not resurrect old sessions. Local password
  sessions remain subject to their existing policies.
- The migration refuses destructive downgrade while bound sessions survive.
  This is not a production recovery runbook.

These checks are local authority checks, not Google account lifecycle
notifications: detecting a Google-side suspension without local changes requires
a separately approved directory lifecycle integration or bounded reauthentication
policy. No refresh/access/ID tokens are stored. A real HTTP adapter, production
registration and browser evidence are still required before activation.

## Next integration slices

1. Compile and execute the PostgreSQL candidate, including session provenance,
   connection revision/disable, membership lifecycle and unchanged local login.
   Qualify provider-side deprovisioning and HTTP/runtime integration before
   registering and enabling the repository in the host.
2. Add the maintained ASP.NET Core OpenID Connect package matching the target
   framework with restored lockfiles and dependency review. Compose the handler
   with the existing cookie/session helpers. Keep tokens transient; request
   only openid/email/profile. No Google API access or offline refresh tokens.
   Use fixed HTTPS callback and fixed local landing routes, generic failures,
   no token or invite logging, and separate rate limits. Validate reverse proxy,
   Data Protection, correlation/nonce cookies and CSRF boundaries.
3. Add capability discovery, localized accessible Google sign-in and invite
   continuation to the active frontend. Keep local password login for legacy
   users and explicit recovery until policy and rollback are verified. Reuse
   the same API/cookie contract for later native clients; external browser
   authentication for native clients is a distinct reviewed transport.
4. Verify real Kestrel and PostgreSQL with a synthetic OIDC provider (positive
   and negative signed tokens, stale/replayed/mismatched state, PKCE, nonce,
   issuer, audience, domain, membership, concurrent invite, no secret exposure)
   and a school-approved test OAuth client. Do not use actual student identities,
   production credentials, or bypass Workspace administrator policy.
5. Institutional approval, maintainer-owned secret configuration, offboarding,
   emergency access and audited rollback precede any production enablement.

Future provider types (Microsoft, other OIDC, SAML), directory provisioning and
credential linking can use the same internal User and external key boundary;
they need provider-specific policies and their own reviewed contracts. This
candidate does not claim support for those providers.

## Verification

The added Application tests exercise invitation-backed creation without a
password, role boundaries, subject lookup after email change, email collision,
connection/claim/invite denials, tenant/account lifecycle and password rejection.
The Application tests use test doubles and the new PostgreSQL integration tests
require the real migration harness. Additional cases exercise old challenges,
connection revision changes, membership/Tenant restoration and missing
repository rejection. Authored tests are not evidence of passing behavior.
Dedicated validation workflow changes belong only on a verification branch,
not in the product PR. Build, CI,
migrated DB, browser and school-approved end-to-end checks remain open.
No production secrets or actual school configuration belong in this repository.

References:
- https://developers.google.com/identity/openid-connect/openid-connect
- https://learn.microsoft.com/en-us/aspnet/core/security/authentication/configure-oidc-web-authentication
