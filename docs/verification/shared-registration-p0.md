# Shared registration P0

Status: **ROUTED WEB CANDIDATE / RELEASE_NO_GO**.

Owner direction on 2026-12-14 prioritizes registering several new users from
one link and configuring that link. OIDC, external verified identity providers
and the verified-existing-account admission workflow are P1/P2, not prerequisites
for this new-account P0. The existing single-recipient invitation remains unchanged.

The separate shared link fixes Tenant, Workspace and issuer; registration creates
only a new ordinary account and Member memberships via the existing password and
session path. Existing emails (including case variants) are refused; no existing
identity, password, role or membership is modified. The claimed email is not
verified, and no claim of email ownership is made. Account squatting is a residual
risk of this model and must be considered before exposure; never use the claimed
email or domain as evidence for elevated privileges.

Proposed bounded settings use 1–500 successful registrations and 1–30 days from
issue or edit. Manager commands issue, version-edit and revoke; lowering the limit
below consumed capacity, stale versions, and reopening closed links are refused.
A successful registration consumes one slot; duplicate/invalid/expired/revoked
requests must consume none. Revoke stops future registration, not existing access.
The token is separate from Invite and manual admission credentials and only its
hash belongs in storage. Raw tokens are issuance-only and must not enter logs or
metadata listings.

This PR implements the Domain and Application path, with focused fake-store
controls. It does not establish database atomicity, HTTP or browser reachability.
P0 still requires the real provider transaction/unique-conflict mapping, schema
and migration, management metadata listing, scoped authority and rate-limited
no-store HTTP, actual account registration and settings UI, and native concurrent
capacity/duplicate/rollback/tenant-denial and browser acceptance. No external
identity-provider adapter or OIDC is required for those P0 slices. No release,
Main merge or production activation is authorized by this candidate.

## Reusable Workspace entry follow-up

The Angular route shows the Workspace name, expiry, Member role and optional
own-survey capability through a no-store, rate-limited preview requiring the
opaque token in the request body. Both registration and authenticated entry use
the existing tenant-scoped link. In session-selection deployments, authenticated
entry currently requires the link target to be the selected Tenant.

Existing accounts authenticate with their existing credentials. PostgreSQL
rechecks the account and session before acquiring the link and workspace
mutation fences. Active membership is idempotent, historical inactive
relationships are refused, and new Member enrollment commits with its capacity
update and audit. The ordinary shared-link path remains automatic. The separate
manual-admission candidate requires a production verified-identity evidence
source before it can be enabled.

## PostgreSQL and management metadata candidate

The shared-link store now has a tenant-scoped migration, composite workspace foreign key, unique credential hash, capacity and timestamp checks, and a version concurrency token. The provider owns the existing unit-of-work transaction; locks the link and current tenant/workspace; serializes registrations at capacity; rejects duplicate email with whole-transaction rollback; and authorizes settings from current account/session/membership rows. Manager listing is bounded and metadata-only. The migration refuses destructive rollback if any shared links exist.

Added native concurrent-capacity and duplicate-email regression tests and migration-inventory coverage. The migration snapshot/designer were prepared from the existing snapshot and need hosted EF model parity verification. No local SDK/DB execution was performed. No HTTP/UI routes or production activation are implied; OIDC and identity-provider work remain P1/P2.


## Routed P0 HTTP candidate

The integration candidate exposes POST /api/auth/register-by-shared-link and
GET/POST/PATCH/revoke under /api/workspaces/{workspaceId}/registration-links.
The existing cookie sign-in, CSRF enforcement and invite/admin rate limit policies
remain in force. Registration is anonymous-only, JSON-body-only and no-store;
manager actions require authenticated current scoped Owner/Admin authority.
The issued token appears only in the successful issuance envelope, never in list
or settings/revoke responses. The shared browser URL will use a fragment, not a
query parameter, and same-origin routing. Tenant resolution is the existing
deployment host/cookie mechanism; unresolved or mismatched scope fails closed.

Updated explicit HTTP/OpenAPI source inventories and added a real Web entry-point
PostgreSQL regression covering independent cookie sessions, manager authorization,
missing CSRF, cross-Tenant denial, duplicate/full denial, settings version checks
and revocation. Hosted execution is required before accepting these outcomes.
#3077's observed CS1061 is repaired by #3109, with fresh CI pending. The existing
invite per-source rate limit remains 10/minute; school NAT burst behavior needs
separate P0 acceptance. No OIDC or external identity provider is required.


## Web presentation candidate

The existing /app/register/invite route supports a separate canonical
#shared=<token> fragment. Startup scrubs it before initial routing and the
shared form takes the credential from one-shot memory. Existing query-based
single-recipient registration behavior remains unchanged. The new form sends
the credential, name, email and password only in the JSON body, uses the
existing CSRF/cookie session boundary without automatic mutation replay, and
rehydrates the current authenticated user from the server before navigation.

Workspace Members exposes an explicit shared-registration management panel
when existing member-management presentation is available. It independently
loads the server-authorized link list and supports issuing, copying, editing
and revoking links with exact versions. The issued URL is creation-only and
cleared on dismissal or actor/workspace replacement. The pinned historical
Angular routes remain unchanged; the two components are embedded surfaces.
English/Japanese labels and focused parsing/fragment cases were added.
No QR rendering is included yet. Native browser acceptance and hosted checks
remain required.

## Hosted backend follow-up

PR #3109 build passed and both native concurrent shared registration tests passed.
PR #3111 additionally passed the real HTTP two-cookie-session and manager settings
journey. The 19 failing RLS fixture tests originated in reflection-based source-row
construction, not shared registration itself. This change creates a valid shared link
through the domain factory only when its migrated relation exists, preserving the
historical fixtures and testing the actual scoped row. Also remove the obsolete EF
Storage import after the System.Transactions fix. Fresh RLS and InspectCode results
remain pending; logical-recovery comparison is a separate open gate.

## Creation-only QR and browser acceptance

Shared issuance adds optional PNG QR material for the exact registration fragment
URL. It reuses the existing local QR renderer, permits only an explicitly allowed
HTTPS host or loopback, and never introduces an arbitrary URL-to-QR endpoint.
The UI binds a bounded PNG only to its own exact issuance URL and clears the
material with the URL. If the origin is not approved for QR, issuance still
returns its creation-only token and the UI retains the copyable URL.

The existing licensed MBJ-02 journey now includes Chromium desktop and WebKit
narrow shared-link browser flows: manager issues a link, two fresh contexts
register distinct accounts from the same URL, capacity denial, versioned settings
edit, revocation and no-credential listing. The test does not write credentials,
traces, screenshots or browser storage state to evidence. Hosted execution is
pending. No OIDC/external verification work was added.

## Session-selection Tenant bootstrap

New Session-resolution links carry a non-secret Tenant ID as a canonical second
fragment field. Startup removes both fields before routing; submission sends the
hint only in JSON. Host/configured-default/subdomain/header resolution cannot be
overridden. In Session mode only an anonymous registration request can select the
explicit active Tenant. The repository still requires the exact token hash in that
Tenant and performs all membership and capacity writes in its scoped transaction.
Neither a wrong hint nor a failed registration emits a Tenant selection cookie.
Successful enrollment sets the server-owned Tenant slug and the auth cookie after
commit. Existing signed-in actors cannot be replaced by the registration flow.

The old token-only fragment remains accepted when a Tenant is already resolved.
Added real session-mode fresh-cookie, foreign-hint, signed-in actor and scoped
membership tests, plus QR and client parser cases. Removed the exact redundant
using reported by #3125 InspectCode SARIF. Hosted checks pending.

## Closed SEC-ARCH evidence catalogue follow-up

The #3123 full backend TRX passed 5,205 cases, including the repaired RLS fixtures,
but the sanitized capture command rejected the execution inputs. The existing
closed catalogue admits only explicitly listed SecurityArchitecture test methods;
the two shared-registration HTTP methods were absent. Register their exact
identities and raise the expected case count from 355 to 357, preserving rejection
of unclassified/duplicate cases and missing, skipped, failed and aborted outcomes.
No approval, policy, activation or historical receipt is changed. Fresh hosted
capture and independent artifact reconciliation remain required.

## School NAT registration budget

Only the new shared-registration endpoint uses a separate source-partitioned
fixed-window policy of 120 requests/minute. The existing login and email-bound
invite policies remain at 10/minute, and link capacity, expiry, CSRF, duplicate
identity and Tenant constraints remain unchanged. This is an initial bounded
classroom budget, not a promise of 120 completed registrations/minute or a
production load qualification. HTTP 429 retains the normal Retry-After response.

Add real Kestrel limit/isolation checks and a real migrated PostgreSQL test with
24 distinct concurrent cookie jars from one actual source address, followed by
capacity denial. The closed SEC-ARCH catalogue now explicitly requires 358
cases, including the added native regression. Hosted results pending; no
production activation or existing security boundary weakening is implied.


## Same-run PR browser verification

The licensed MBJ-02 command remains intact. Extract its shared-registration
journey into a common module and add a dedicated Test-only PR browser lane,
using the same-run .NET/Angular runtime and migrated disposable PostgreSQL.
The lane uses the existing pinned Playwright image and functional Compose
harness without licensed rebuilds or production credentials. Both desktop
Chromium and narrow WebKit must establish two distinct users from one URL,
verify the QR, reject a full link, edit and revoke it, reject the revoked link,
and verify metadata privacy and button disablement. Only an exact finite
receipt is uploaded; failure/missing/duplicate/stale cases cannot pass.
The existing functional-fast aggregate requires the selected lane to succeed.
The router selects relevant source/build owners, integration branch changes
and unresolved diffs. Documentation-only changes remain exempt. No new
ruleset status context or live branch-protection modification is introduced.
Full hosted execution is pending. RELEASE_NO_GO remains unchanged.

## InspectCode follow-up

The #3138 SARIF identifies eight warnings in the changed native tests and
fixture. Materialize the Set-Cookie values once, use the flow-proven non-null
values, capture only immutable address and workspace identity in the concurrent
registration closure, and make the nullable TryRemove output explicit. Assign
HttpClient BaseAddress after acquiring the using-owned client. No registration
behavior or test assertion is removed. Fresh hosted InspectCode is required.

## Logical recovery mismatch localization

The hosted #3074 logical recovery qualification passed before the shared-link
schema migration. Subsequent #3077/#3109 and #3138 runs failed; the most recent
closed diagnostic identifies one changed constraint and one changed trigger,
with rows, sequences, roles, memberships and database security still equal.
Add only finite diagnostic counters for constraint kind, changed fields,
internal/user trigger classification and three source-known relation groups.
Arbitrary relation names, definitions, raw expressions and OIDs remain private.
The strict schema and portable catalog acceptance criteria are untouched.
Root cause remains unconfirmed pending the new native receipt; do not drop
constraints or rewrite the already-applied integration migration speculatively.


## Shared CHECK definition diagnostic follow-up

Hosted #3147 logical restore run 49310913926 reported equal rows, sequences,
roles, memberships and database security, but unequal exact schema and portable
catalog. Its bounded receipt localizes one changed CHECK on
`public.shared_registration_links` (definition and raw tree), and one changed
internal trigger definition on another relation. Add a closed diagnostic for the
three source-known shared CHECK identities and a lexical parentheses/whitespace
observation that excludes string literals. This is not SQL equivalence and does
not qualify recovery or change the acceptance oracle. Unknown identities and
all raw definitions remain private. No migration or constraint is modified.
A new exact native receipt is required before selecting the product correction.


## Canonical capacity CHECK migration

The exact #3046 integration-head logical run 49312899490 identifies the
capacity CHECK only: one changed definition/raw tree, with the lexical
parentheses/whitespace-only counter set and the other-text counter clear.
The original migration used two BETWEEN expressions inside a conjunction.
A forward migration replaces them with five explicit comparisons, preserving
1–500 limits, nonnegative consumed capacity not exceeding the limit, and
positive version numbers. The original migration and designer remain untouched;
configuration and latest snapshot match the new migration target model.
The migration replaces the validated constraint transactionally without changing
rows, roles, or the recovery comparison. A native regression checks valid extremes,
rejects all invalid boundary writes under the named constraint, and checks persisted
state after rejection. The exact logical restore and native acceptance still must
pass; the raw internal trigger observation must also remain covered by the existing
portable catalog oracle. This candidate does not establish recovery qualification.


## Portable trigger mismatch after the capacity migration

The exact integration logical run 49313799340 and component run 49313751686
both confirm exact schema equality and zero changed CHECK definitions after
#3150. Rows, sequences and database authority also remain equal. Only the
portable catalog still differs; raw internal-trigger definition counters are
not enough to establish which logical field differs. Compare the already
validated private portable projections with bounded category, changed trigger
field, and firing-group counters. Separate changed membership from reordering
of generated RI-only and mixed/exact-name groups. Neither identifiers nor
expressions nor firing order contents are published. This is diagnostic only:
exact portable catalog acceptance, trigger identity checks and firing order
comparison are unchanged. A fresh native receipt is required before changing
the restore plan or schema further.


## Workspace identity index consolidation

The #3151 native receipt (49315133094) shows all 1,288 logical trigger identities
and every firing group present and unchanged, with only 16 trigger rows differing
in their supportingIndex and nested constraint metadata. All non-trigger catalog
categories and exact schema remain equal. Source inspection identifies a concrete
ambiguity: WPC created `UX_workspaces_TenantId_Id_wpc02d` before the shared-link
migration added the equivalent `AK_workspaces_TenantId_Id` unique constraint.
PostgreSQL can bind a restored FK to the other equivalent index when their
creation order changes. Consolidate this pair in a forward migration: drop the
newer constraint with RESTRICT, then attach the original index as the canonical
EF alternate key, retaining its OID and existing FK dependencies. Any unexpected
dependency on the duplicate fails closed. The model and prior migrations are
unchanged. Down restores the prior index pair and rebinds only the exact index's
ordinary validated FK dependencies in captured order, rejecting unsupported
metadata; no CASCADE, data mutation or recovery-oracle change. Native coverage
checks the retained FK definitions, index identity, downgrade/reapply and link
row preservation. This is a concrete source-supported remediation candidate;
the exact fresh native receipt must establish whether it accounts for all 16
observed trigger differences before recovery qualification.
