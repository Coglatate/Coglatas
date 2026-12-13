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

This is signed-in authoring discoverability and operator setup only. It does
not activate public surveys, public branching, Durable Export or held
features, or change RELEASE_NO_GO. Before enabling public entry, follow the
restricted pilot admission worksheet and independently verify the exact
target configuration. No production account or grant was modified by the PR.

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
