# Basic AQ browser CI qualification

The selected PR CI job reuses the exact same-run Angular and .NET runtime
artifact and the existing isolated Compose harness, with migrated disposable
PostgreSQL and a loopback-only browser. Synthetic accounts, capability grants,
Events, forms, public program, survey links and feedback are created through
existing authorized HTTP routes. Only the Test stack enables public surveys.
No new production seed or endpoint is introduced.

The fixed manifest runs ten cases in Chromium and WebKit mobile
viewport projects (20 executions): four authoring/QR/template cases, one
first-use case where a newly invited Tenant member receives an explicit
Workspace creation grant, creates a Workspace and Project, and edits the
Event and Survey metadata with Workspace grants issued by a separate
administrator. It verifies QR distribution, an independent response, results, CSV,
reception closure and grant revocation. The suite also includes one
Tenant grant administration case, three guest/receipt cases and one
protected feedback reconnect case. The cross-Tenant authoring case uses
a distinct multi-Tenant fixture;
it is not deleted or weakened, and this single-Tenant lane does not claim it.
Durable Export and public conditional branching remain outside this lane.

The report validator rejects missing cases, retries, skips, unexpected results,
duplicates and runner errors. The host requires successful harness cleanup
and the existing before/after runtime image evidence. Only a finite receipt
is published. Private reports and process output are not uploaded.

The Workspace Survey profile runs the public lifecycle in both browser engines.
It uses a separate disposable Compose project with migrated PostgreSQL and
enables the normal Workspace durable export pipeline on dedicated local test
storage. The test creates the Workspace,
grants operator capabilities and completes the Survey and respondent
operations through the UI.

The canonical changed-file router selects basic (20 cases), cross-Tenant
(2 cases) and Workspace Survey (2 cases) for AQ and Forms owners, relevant shared
runtime inputs, non-documentation AQ integration changes, or an unresolved diff.
The existing `functional-fast` aggregate requires the selected matrix to succeed;
only an explicitly unselected route may skip it. Missing, failed, cancelled,
or unexpectedly skipped evidence fails closed. Each profile executes without
step-level scope exemptions and must publish their finite receipt. The
required-check registry records the prerequisite without adding or renaming a
required check. Existing owner checks, ruleset configuration, assertions and
execution budgets remain unchanged. Routing and actual aggregate-shell tests
cover the success and fail-closed paths.

A green job does not establish school/pilot/production approval, numerical
performance, physical device/QR testing or complete extension acceptance.
RELEASE_NO_GO.
