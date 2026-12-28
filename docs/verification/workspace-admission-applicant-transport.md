# Workspace admission applicant transport candidate

Status: **UNROUTED / RELEASE_NO_GO**.

Adds a route-local credential consumer, authenticated HTTP adapter and
applicant state owner targeting the proposed #3045 receipt/submit contract.
The already integrated #3040 applicant component receives only a projection
and explicit submit intent. No routes or providers are registered.

The future landing owner must consume and remove the canonical fragment
before routing/analytics, refuse invalid or query-based credentials and
keep the returned secret only in transient memory. It must construct the
state after a valid current Tenant session. The state also captures the initial
authenticated snapshot and refuses reuse after its replacement, even if a
parent guard was not changed. The parent must dispose before any actor,
session or Tenant replacement (including same-actor login), and dispose
on navigation. This initial candidate does not persist a token across
sign-in or Tenant selection; an applicant must reopen their original link
after establishing the correct current session.

The HTTP adapter uses the existing first-party cookie/CSRF interceptor
and fixed relative POST paths. A new opt-in client guard checks context
before dispatch, after async CSRF acquisition and before error recovery.
Guarded mutations do not auto-retry on CSRF errors; existing unguarded
behavior is unchanged. A response is allowlist-projected only when the
captured session snapshot and parent generation remain current.
No actor ID, Workspace ID, context ID or raw error is transmitted with
the applicant command, only the canonical token in its body. The local
Workspace ID verifies the submit receipt. After every attempted submit,
a separate authoritative read reconciles the result without automatic
resubmission or optimistic membership. The initial HTTP server contract,
routing, referrer/logging/analytics policy and actual identity source
remain unqualified.

The owner must use the canonical application auth/tenant/realtime
invalidation lifecycle when it is wired. The client boundary is defense
in depth, not authorization, and cannot undo a committed command.
No production transport registration, DB migration, RLS activation,
new credential persistence, dependency, or Main change is included.
