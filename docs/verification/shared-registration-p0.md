# Shared registration P0

Status: **APPLICATION CORE CANDIDATE / NOT ROUTED / RELEASE_NO_GO**.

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
