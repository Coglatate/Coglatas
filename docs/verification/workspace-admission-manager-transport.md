# Workspace admission manager transport

Status: **UNROUTED / RELEASE_NO_GO**.

The integration branch now contains the HTTP and presentation slices.
This route-local manager transport implements the exact candidate HTTP
paths and body fields. It consumes only bounded scoped pages, validates
cursor continuation against the last record, allowlist-projects metadata
without credentials, and accepts a creation-only QR/URL response only
after an explicit issue request with matching Workspace, settings and
current actor generation. The existing HTTP guard and cookie/CSRF
interceptor prevent obsolete dispatch and automatic mutation replay.

The state owner obtains manager presentation availability from two
successful authorized list reads, not a client role claim. Every review
must match the current page identity and exact server link/request
versions. Revoke uses an exact currently displayed link version. Mutations
clear stale pages; review/revoke reconcile through fresh authoritative
reads. Issuance retains its one-time response for explicit dismissal,
rather than silently refreshing it away. After issuance, further mutations
require fresh pages. Server permission, current identity, and atomic
decision semantics remain the authority. The new unrouted parent binds share, review, and a responsive link list
with explicit revoke confirmation and localized labels. It clears state
on input generation and observed authentication snapshot replacement.
The future routed host must still invalidate the supplied generation
before Tenant switching and protected-state invalidation. No routes
or runtime registration yet.

A locale-specific missing-name placeholder is supplied by the caller.
The page cursor limit is the existing 50-row contract. This candidate
does not activate the backend, production schema, identity provider, RLS,
or release. Unit tests use the real Angular HttpClient testing backend
and normal authentication interceptor, not a real network backend.

Ten focused Angular cases cover strict page projections, current scope denial,
exact review/revoke versions, uncertain command reconciliation, one-time
share retention and origin refusal, context replacement, and composed UI
binding/localization. They require exact-head hosted verification.
