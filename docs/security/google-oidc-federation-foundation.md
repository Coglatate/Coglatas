# Google OIDC federation: school pilot

Status: **Synthetic-provider host and SPA integration qualified on isolated
verification candidates. Integrated product PR remains draft; production
activation is not approved.** The ordinary product CI must be green at the
final integrated head. See the evidence in PR #2727.

## Identity and authorization boundaries

The school owns and approves its Google Workspace OAuth client. Coglatas
does not collect or issue the user's Google password or a separate login
username. The pilot provisions ordinary system-role accounts only after
an authorized invitation is accepted. Existing application data, membership,
authorization and auditing remain bound to the canonical internal User UUID.

The external identity key is canonical issuer plus opaque, case-sensitive
subject. Neither a matching email nor the hosted domain grants an existing
account, Tenant role, Workspace role or platform authority. A new subject
requires an unconsumed invitation in the resolved Tenant with the same
normalized verified email; an existing-email collision fails closed. An
existing link must still have an active account and originating Tenant
membership. A Workspace role comes exclusively from the existing invitation
workflow. A returning Google account is resolved by subject even if its
email changes.

The existing required PasswordHash field is empty for an external-only
account. Such accounts cannot acquire a password through local password
change or legacy invitation acceptance; local password verification rejects
them without mutating lockout state. Existing credential-bearing accounts
continue to use the ordinary password flow. Privileged accounts, automatic
linking of pre-existing accounts, link deletion/recovery and additional
identity providers require separately reviewed policies.

## Host and browser flow

- The opt-in ASP.NET Core OpenID Connect scheme is registered only when
  Authentication:Google:Enabled is true. The persisted federation repository
  remains registered independently so that previously issued sessions can be
  validated after initiation is disabled.
- The server-emitted runtime configuration contains only a boolean
  authentication.google presentation hint for an active, eligible connection
  in the resolved Tenant and the configured public HTTPS origin. The login
  and invitation screens default to unavailable, preserve password login,
  localize the Google action in English and Japanese, and prevent parallel
  password/Google submissions.
- The same-origin POST /api/auth/google/start requires the existing CSRF
  mechanism and exact HTTPS origin. An invitation, if supplied, is sent in
  the request body, not in a plain URL or browser storage. The server
  validates the current connection and Tenant and returns only the exact
  Google authorization URL produced by the standard OIDC handler. The SPA
  checks its destination and fixed callback before navigation. The general
  cross-origin HTTP redirect denial and CSP form-action policy are unchanged.
- The handler uses Authorization Code, PKCE, state, nonce, correlation,
  HTTPS metadata and signing keys. The GoogleSignedIdTokenHandler explicitly
  requires a verified RS256 signature on the original token, including in
  code flow. Claim projection rejects ambiguous claims; issuer, audience,
  authorized party, hosted domain, verified email and subject are checked.
  Protected state binds the current connection revision and Tenant. Only
  OnTicketReceived after protocol completion invokes the application service.
- User, external link, invitation consumption, membership and canonical DB
  session are committed atomically before the existing application cookie
  is issued. No Google password, refresh token, access token or ID token
  is stored. The only requested scopes are openid, email and profile.
  Provider claims are never used as application roles. Callback failures
  redirect to a fixed local page and expose only a generic error.

## Persistence and local authority

Migration 20261208100000_AddFederatedIdentityPersistence creates the
SQL-managed connection and global external identity relations. Connections
are disabled by default. Links use exact C-collated issuer/subject keys,
immutable ownership, and a deferred User foreign key. Connection and
membership checks and transaction-scoped identity serialization prevent
competing creation from linking an account by email or leaving partial data. The sign-in boundary also requires
a clean PostgreSQL scope that can own its complete transaction. Caller-owned,
ambient or enlisted transactions and unrelated pending tracked writes are
rejected before admission mutations. This preserves caller state and the
operation's rollback authority.

Migration 20261208110000_BindFederatedSessionsToConnectionRevision adds
the connection revision and four nullable session provenance fields. The
session foreign keys bind the exact connection and external account owner.
Changing connection policy rotates its revision. A previous challenge or
session cannot become valid again merely because a connection is re-enabled.
The session validator reads the persisted origin connection, link, account
and Tenant authority even when no Tenant is selected. Loss of originating
membership or active Tenant revokes affected sessions; restoration does not
resurrect them. A populated federation downgrade is intentionally blocked.

New federated sessions use a one-hour absolute database expiry and a
non-sliding authentication cookie. Activity does not extend the deadline.
A new successful provider authorization issues a new session for the same
canonical User. Existing password sessions retain their eight-hour
database policy. This is a conservative pilot setting, not yet an approved
school policy; previously issued sessions are not retroactively shortened.

These are **local** authority controls, not Google Workspace directory
notifications. Production realtime subscription and ordinary dispatch
authorizers were exercised against actual migrated PostgreSQL federated
sessions: active, expired, newly authorized, and revision-invalidated.
They recheck persisted session authority; this does not establish physical
socket termination, browser delivery, or immediate provider-side suspension
propagation. Those operational and live transport gates remain open.

## Evidence

| Candidate / observation | Result |
| --- | --- |
| 8a1ed512, ordinary PR CI 48053212912 | 17/17 jobs, 4,732/4,732 backend and 12/12 architecture cases |
| 5ff4ce1d, verification 7b5bde38, run 48073178054 | Locked restore, Release build, 79/79 selected backend and 12/12 architecture cases; zero skips |
| a1444fd8, ordinary PR CI 48176295397 | 4,749/4,749 backend and 12/12 architecture cases; ReSharper gate failed on ten changed-file findings |
| 66115bb5, verification 87928804, run 48177535817 | Frontend and backend jobs passed; 79/79 selected backend, 12/12 architecture, four focused Angular spec files and production Angular build |
| 82810db2 | Promoted the sixteen exact tested UI candidate file blobs, excluding temporary workflow |
| 7f45dcbe, run 48194608273 | Product build failed at CS0246 after a required namespace was removed; corrected at 4963d2b3 |
| 71e96a91, verification 3733a679, run 48198662033 | Locked restore, Release build, 80/80 backend and 12/12 architecture cases; Angular checks and production build passed, zero backend skips |
| a9cf9d5d, verification ba68b2e3, run 48199045075 | 81/81 backend, 12/12 architecture cases; persisted realtime authority checks passed, zero skips |
| 671494ae and f1823c20 | Promoted the five bounded-session files and two realtime test files by exact blob identity; no temporary workflow |
| 8cf7695a, independent ReSharper run 48200281095 | Release build and existing changed-file gate passed; 0 changed-file warning-or-higher results (99 in the analyzed scope overall) |
| c4473004, verification 22232a02, run 48200400677 | 83/83 selected backend and 12/12 architecture cases, zero skips; transaction ownership and caller-state preservation controls passed |
| 88a5ab41 | Promoted five exact transaction-ownership product blobs; no temporary workflow |

The ten inspection findings concern fixture resource lifetime, naming and
redundant initialization/imports; corrective code is present after
82810db2. The required namespace was restored and the isolated build
requalified. The independent ReSharper gate passed at 8cf7695a with no
changed-file findings. The latest integrated head and its ordinary product
CI still require requalification. The synthetic
provider tests exercise actual Kestrel HTTPS, signed tokens, PostgreSQL,
canonical cookie issuance and returning login, plus invalid state, nonce,
correlation, signature, audience, issuer, domain, email verification,
connection revision and replay denial. The Angular tests exercise the
presentation and same-origin transport in a mocked frontend. This is not
evidence of a complete real-browser or Google Workspace sign-in. Existing
build-size warnings remain. No temporary verification workflow is part of
the product changes.

## Operator readiness and rollback

See [Google OIDC pilot runbook](google-oidc-pilot-runbook.md). Production
activation remains blocked until the school-authorized maintainer approves
the OAuth client and account lifecycle, completes controlled real-browser
and approved test-account verification, validates backup and recovery,
reviews access/log privacy, and records an all-green final release gate.
No actual school identifiers or credentials belong in this repository.

## References

- https://developers.google.com/identity/openid-connect/openid-connect
- https://learn.microsoft.com/en-us/aspnet/core/security/authentication/configure-oidc-web-authentication
- https://github.com/dotnet/aspnetcore/blob/v11.0.0/src/Security/Authentication/OpenIdConnect/src/OpenIdConnectHandler.cs
- https://github.com/AzureAD/azure-activedirectory-identitymodel-extensions-for-dotnet/blob/8.19.2/src/System.IdentityModel.Tokens.Jwt/JwtSecurityTokenConverter.cs
