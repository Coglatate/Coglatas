# Workspace admission read and transport contract candidate

Status: **UNREGISTERED / RELEASE_NO_GO**.

This combined qualification branch includes pinned #3044, including the
predecessor domain, command, membership, schema and draft RLS changes.
It adds independent read ownership. Do not land overlapping predecessors
and this candidate independently.

The manager link list exposes link identity, issuance/expiry/revocation,
capacity and version only. It never joins credential hashes. The request
list joins exact scoped link/request keys and only the applicant's readable
display name; deleted/inactive accounts return a null name rather than
an email or alternate identity. A presentation hint for reviewability is
not current approval authority. All mutation commands reauthorize and
revalidate versions, identity and membership. A UI must localize the
missing-name placeholder and create a fresh non-secret page generation on
each successful read.

Both lists require current scoped active Owner/Admin authority in the
caller actor context. Stable descending keyset cursors use issuance time
and link ID, or request time, link ID and request ID respectively. At most
50 rows are returned; the extra row determines continuation. Cursors are
positions, not capabilities or snapshots across concurrent requests.
No total count, credential, applicant ID, email, account/session ID or
cross-workspace data is returned. The actual HTTP adapter must validate
cursor shape and reauthorize every request.

Applicant reads accept a canonical token only from the request body;
hash lookup is restricted to the current Tenant and resolves the Workspace.
The exact link is locked before current authority reads. Only the caller's
own record may be returned. A verified active Tenant account with no
Workspace membership can see its current receipt, or an eligible state
for an unexpired, unrevoked link with capacity. An active member can see
their exact own approved receipt, not any other request, even when
independent applicant verification is no longer present. Current active
membership and valid current account/session are still mandatory.
Unverified nonmembers, invalid or foreign credentials, missing sessions
and unavailable reads return the same null result. No raw token or hash is serialized. Approval is not a session or
access token. A lost submit response may be recovered through the own
receipt read, not by retrying the mutation blindly.

## Proposed HTTP binding (not registered)

| Method | Candidate route | Input / result |
| --- | --- | --- |
| GET | /api/workspaces/{workspaceId}/admission/links | take, composite link cursor / bounded page |
| GET | /api/workspaces/{workspaceId}/admission/requests | take, composite request cursor / bounded page |
| POST | /api/workspaces/{workspaceId}/admission/links | requestLimit, validForDays / creation-only share |
| POST | /api/workspaces/{workspaceId}/admission/links/{linkId}/revoke | expectedLinkVersionNo |
| POST | /api/workspaces/{workspaceId}/admission/requests/review | approve, bounded versioned selections |
| POST | /api/admission/own | token in body / own receipt or generic unavailable |
| POST | /api/admission/submit | token in body / pending receipt |

The eventual controller must use the canonical ApiEnvelope, authenticated
cookie and current session/tenant pipeline, CSRF validation on every POST
(including the token read), existing HTTP rate-limit ownership with approved
limits, no-store responses, bounded input, and generic disclosure-safe
failures. The QR artifact must use trusted deployment origin, never request
Host or an untrusted URL. No public anonymous token lookup, credential
listing, token in query/path, browser persistence, or automatic enrollment.
No routes or runtime registration are added here. The production migration,
RLS/runtime role, real verified-identity provider, read/command security
inventory, route binding and real browser acceptance remain required.

Three combined PostgreSQL scenarios cover stable same-timestamp pagination,
management denial, absence of token/hash/email fields, per-applicant
receipt isolation, approval and historical receipt after revocation,
unverified/malformed token refusal and current session revocation.
The isolated model includes scoped indexes for both cursor orderings.
No tests have yet run on this combined head.

## Integration review repairs

Own-receipt authority and canonical general/new-relationship eligibility
now live in Application policies with focused unit regressions. Approval
identifies every participant under the scoped link locks and acquires
identity locks before the existing exclusive Workspace mutation fence,
instead of upgrading a shared Workspace lock at save. Two native provider
scenarios cover different-link approvals waiting on the same Workspace
and an incumbent writer following the invite account/Tenant membership
lock order before AppDbContext membership save. The latter is a targeted
lock-order reproduction, not a full AuthService invite acceptance journey.
The complete production writer lock-order matrix remains unqualified.
The applicant receipt scenario now revokes the actual approved applicant's
session, and the RLS fixture checks exact visible Tenant and link identity,
not only credential counts.
