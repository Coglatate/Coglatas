# Workspace admission applicant and review presentation

Status: **UNROUTED / NO_RUNTIME_OR_MEMBERSHIP_APPROVAL**.

Independent presentation slice for the member-onboarding workstream. It adds
a request surface for the applicant and a review surface for a current
authorized Workspace manager. Neither surface is routed or bound to an API.

The initial candidate uses one current authorized page of at most 50
requests. This is a provisional UI batching bound, not a production API
limit. Selection includes only reviewable pending rows. Both approve and
reject require a separate confirmation and send the original request and
link versions. New page/actor/scope changes, missing permission, and active
submission discard selections; expiry is rechecked at confirmation.
Selection does not extend to undisplayed pages. The parent must use a new
page identity for each authoritative read and bind the context generation
to the current actor, session and Tenant/Workspace. No optimistic success
or membership change is displayed. Old rows are also discarded during a
busy actor/page replacement. A submitted decision requires a new
authoritative page before another command, even after transient absence
or denial; the actual API must define
per-item outcomes, duplicates, concurrency, audit, and transaction scope.

The applicant receives only a current projection, not the link credential.
It displays sign-in, verified-identity, eligible, pending, approved,
rejected or unavailable status and emits an explicit submit intent only
when eligible. The parent must resolve identity and eligibility on the
server, consume/remove the link fragment, bind the current session, and
refresh the projection on result. Transient absence cannot unlock the same
submitted projection. Approval is not evidence of access.
The current account and link authority prerequisites are in #3025 and
#3038; proposed sharing transport is in #3039.

All UI text uses Angular interpolation. No browser persistence, token
logging, raw credential transport, external service, public route,
membership grant, or activation is included. Production API, query
authorization, per-item outcome UX, accessibility/browser and real
database qualification remain required. Synthetic component tests require
fresh hosted execution.
