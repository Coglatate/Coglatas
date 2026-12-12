# AQ project event draft entry

The existing signed-in AQ management index now offers an explicit draft-event
creation panel. It enumerates only the selected Workspace's authorized Project
page, and validates the selected Project's current view and event-creation
authority, active Workspace contribution authority, and Workspace-scoped
survey.manage grant through the boolean-only protected
GET /api/v1/core/projects/aq-event-creation-access?projectId=...&workspaceId=...
projection. Missing, mismatched or unauthorized resources produce the same
false result; the read grants no authority.

The form uses the existing authenticated, CSRF-protected POST /api/events
command with the selected Project as its only owner and Draft status. That
command retains its existing independent server-side authorization. AQ
management operations separately recheck the AQ grant. The access projection
is advisory and is not a transactional precondition of the legacy event
command. No public event, survey, reception or notification is activated.
Times are entered in the browser's local time zone and sent as UTC instants.

The panel validates the response's identity, owner and draft status before
offering the management link, discards results when the actor or scope changes,
and does not automatically replay an uncertain non-idempotent creation.
Operators must reconcile the existing event list before attempting another
creation. Project setup and explicit operator capability assignment remain
separate steps.

Regression controls cover the new OpenAPI response and composed protected
endpoint inventory, current scope/grant denial and actual hosted draft
creation/management. This PR is not release approval and does not alter any
public-activation switch or production data. The full operator browser journey
and combined candidate remain subject to hosted CI and target qualification.
