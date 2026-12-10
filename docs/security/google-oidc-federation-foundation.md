# Google OIDC federation: school pilot

Status: **Synthetic-provider host, real browser and bounded local session
termination qualified on isolated verification candidates. Integrated product
PR remains draft; production activation is not approved.** Product Head
`c56c16f4` passed all 17 ordinary PR CI jobs. See the evidence in PR #2727
and requalify any later integrated head before release.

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
They recheck persisted session authority on every protected invocation and
ordinary dispatch. Native and Chromium/WebKit TLS WebSocket qualification
demonstrated positive delivery and denial after persisted expiry or connection
revision change. The Angular terminal-close path rechecks canonical HTTP
session status and clears protected state after an authoritative denial,
without treating a transient HTTP failure as logout.

An optional instance-local monitor uses fresh tenant-bound, read-only
authority observations and can terminate idle federated sockets without
client invocation or dispatch. It is disabled by default via
`Realtime:EnableFederatedSessionMonitor`. The provisional limits are 128
tracked connections per instance (including failed closing entries), at most
16 observations per sweep, four concurrent authority reads, one-second loop
delay, ten-second refresh eligibility, two-second cooperative read deadline,
sixty-second maximum observation age and five-second abort retry eligibility.
These are not strict wall-clock guarantees or production capacity claims.
Valid local password sessions are not periodically tracked; enabling the
monitor adds admission classification reads. Observations do not extend
expiry, update LastSeenAt or repeatedly write denial audits. Failed abort
requests retain a non-renewable closing entry until a non-throwing abort
request or disconnect; acceptance of an abort request alone is not proof
of physical closure.

Native and real Angular Chromium/WebKit synthetic-provider cases proved
autonomous local expiry/revision termination on the earlier qualified
monitor candidate. The subsequent abort-retry revision passed the full
product regression and independent two-Kestrel-host tests against shared
PostgreSQL. The original two-host tests use independent cookies, key rings and
registries within one test process. Later verification-only tests on the
current product baseline use independent OS processes, a shared synthetic
key ring and a common migrated PostgreSQL database. They qualified local
session revocation, normal restart, abrupt worker loss, surviving and
replacement node cookie admission, and connection-revision invalidation
while the surviving processes remain alive. These are same-runner tests,
not a scale-out event backplane, production load balancer or separate-VM
qualification. Real provider-side suspension propagation, production
capacity and production key protection remain unqualified. No Google directory synchronization is implemented.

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
| e50123a7, ordinary PR CI 48279380802 | 17/17 jobs, 4,768/4,768 backend, 12/12 architecture, 2,378/2,378 Angular |
| Autonomous browser R2, run 48312762117 | 149/149 backend, 12/12 architecture, four independent autonomous Chromium/WebKit expiry/revision journeys |
| f7f1607c, ordinary PR CI 48339882727 | 17/17 jobs, 4,779/4,779 backend, 12/12 architecture, 2,378/2,378 Angular |
| 9c882904, ordinary PR CI 48430827334 | 17/17 jobs, 4,782/4,782 backend, 12/12 architecture, 2,378/2,378 Angular, zero changed-file ReSharper findings |
| 1fe179cd, run 48438656783 | 143/143 selected backend, 12/12 architecture; two-host persisted-authority and synthetic full-capacity/concurrent-read controls; zero skips |
| c56c16f4, [ordinary PR CI 48499077471](https://github.com/Coglatate/Coglatas/actions/runs/48499077471) | 17/17 jobs, 4,784 backend, 12 architecture, 2,378 Angular and 461 browser tests; Actor Replacement 17/17 criteria, exact tree and cleanup |
| 6eb75143, [run 48500577995](https://github.com/Coglatate/Coglatas/actions/runs/48500577995) | 145/145 selected backend, 12/12 architecture, zero skips; shared-cookie and persisted revocation across independent OS processes; one verification-only compiler warning |
| ef185dc0, [run 48504639578](https://github.com/Coglatate/Coglatas/actions/runs/48504639578) | Warning-free Release build, 146/146 selected backend, 12/12 architecture, zero skips; previous shared-cookie case and abrupt process loss, replacement and persisted revision denial; test evidence SHA-256 verified |

The ten inspection findings concern fixture resource lifetime, naming and
redundant initialization/imports; corrective code is present after
82810db2. The required namespace was restored and the isolated build
requalified. The independent ReSharper gate passed at 8cf7695a with no
changed-file findings. The later integrated Head 9c882904 passed ordinary PR CI. The synthetic
provider tests exercise actual Kestrel HTTPS, signed tokens, PostgreSQL,
canonical cookie issuance and returning login, plus invalid state, nonce,
correlation, signature, audience, issuer, domain, email verification,
connection revision and replay denial. Separate real Chromium and WebKit
journeys use production-built Angular and the synthetic provider, not a
real Google Workspace tenant or school credential. Existing build-size
warnings and ReSharper's source-generator compatibility warning remain;
99 warning-or-higher findings outside changed files are not erased by a
passing changed-file gate. No temporary verification workflow is part of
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
