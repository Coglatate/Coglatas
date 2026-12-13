# AQ Forms operator entry

The signed-in Forms navigation opens the existing presentation-management route
(/app/aq/manage). Select an accessible Workspace in the Forms panel. The
catalogue link is shown only after the existing workspace-access endpoint
explicitly returns canOpenCatalogue=true; its target remains the canonical
Workspace survey route. An empty event list is not an empty form catalogue.

A current Tenant Owner/Admin with a selected Workspace Owner/Admin membership
can explicitly grant their own account survey.questions.edit and survey.manage,
one command at a time, using the existing CSRF-protected tenant capability
API. The panel reads the current grant inventory, retains only matching
slot keys and refuses to issue commands if that inventory is unverified or
the slot already exists, including revoked or expired slots. The command
is still an audited server-authorized upsert; concurrent administrators must
coordinate changes. The UI does not automatically grant permissions, transfer
authority, mutate the database directly or override server-side authorization.
Existing grant changes use the established administration API.

After each confirmed command, the panel reloads the authoritative catalogue
decision and grant inventory. A rejected or uncertain command must be
reconciled through Reload permissions before retrying. A direct route, a
SystemAdmin label, or the presence of a sidebar entry alone confers no access.

Before enabling public entry in a deployment, follow the restricted pilot
admission worksheet and verify the target configuration. Formal service release
remains `RELEASE_NO_GO` until owner approval.

## Publish a Workspace Survey

1. Open the Workspace Survey catalogue. Create a draft, set its title and description, and save the questions and answer options in the common editor.
2. Review and save an immutable question version. Open the public Survey controls on the catalogue row, select that version, and confirm publication.
3. Create a public entry code. Copy the URL or save the QR image. Open the URL in an independent browser context to verify the respondent's view.
4. Select the question version in the results view. Use the response list or summary if you have `feedback.read.managed`. With `feedback.export.aggregate`, request the aggregate CSV, check the request status, and save it when ready. If receipt delivery is uncertain, use the recovery action on the same request. If generation fails, review the status and use the displayed retry action.
5. Close reception and confirm the change. The operator can reopen reception later. Published versions and their accepted responses remain available to authorized readers.

The public lifecycle runs in both Chromium and WebKit against the real backend
and disposable PostgreSQL. The [API contract](../API_CONTRACTS.md#workspace-survey-public-lifecycle)
describes revision checks, versioned results and download authorization.

Regression scope: component tests cover explicit grants, non-manager denial,
malformed inventory, existing slots and stale access responses. The existing
seven-question-type real-backend browser journey opens Forms through the
mobile navigation. Chromium starts with the synthetic bootstrap owner,
creates a Workspace through the dashboard and selects the new Workspace in
Forms. The test confirms the catalogue is initially
unavailable, explicitly obtains each grant through the page, waits for the
resulting authorization reconnect and scope recheck, and publishes a version. WebKit exercises the separately provisioned operator. The isolated
browser run must qualify independently of any production rehearsal.

The failed browser run for this change exposed only the authoring suite phase.
Incomplete runs now carry a bounded diagnostic consisting of fixed test titles,
engine identifiers, failure dispositions and optional test-source line numbers.
Raw Playwright reports, messages, stacks, payloads and fixture values remain
private. The success receipt and all required cases remain unchanged.

## Published Workspace survey details

Workspace authors with current question-edit and survey-management grants can
update an already published Workspace survey's title and optional description.
The existing metadata command requires the reviewed form version and current
metadata for a published edit. A stale version or baseline returns a conflict.
A draft request may continue to omit the version. Revoked management authority
removes the editing action from the catalogue and masks the command with 404.

These changes update descriptive fields on the form definition and produce the
existing metadata audit event. Readers that display the live form definition
can see the new details. The command does not advance the question version or
modify published fields, composed schemas, or submissions.
