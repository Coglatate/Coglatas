# Basic AQ browser CI qualification

The selected PR CI job reuses the exact same-run Angular and .NET runtime
artifact and the existing isolated Compose harness, with migrated disposable
PostgreSQL and a loopback-only browser. Synthetic accounts, capability grants,
Events, forms, public program, survey links and feedback are created through
existing authorized HTTP routes. Only the Test stack enables public surveys.
No new production seed or endpoint is introduced.

The fixed manifest runs twelve cases in Chromium and WebKit mobile
viewport projects (24 executions). It includes four authoring, QR, and template cases and one
first-use case where a newly invited Tenant member receives an explicit
Workspace creation grant, creates a Workspace and Project, and edits the
Event and Survey metadata with Workspace grants issued by a separate
administrator. It verifies QR distribution, an independent response, results, CSV,
reception closure and grant revocation. The suite also includes one
Tenant grant administration case, three guest/receipt cases and one
protected feedback reconnect case. The cross-Tenant authoring case uses
a distinct multi-Tenant fixture;
it is not deleted or weakened, and this single-Tenant lane does not claim it.
The Event branching case reviews and publishes a pinned composition through the operator UI,
then verifies the supplemental path and abandonment of supplemental answers in the respondent UI.
The branching journey also prepares replacement question versions, reviews their exact composition in the operator UI, and submits a response on the replacement composition. It verifies that the prior header approval ends when the publication changes, then uses the protected API to review, release, and revoke a header for the replacement.
The Event Schedule case edits Event dates, reschedules a presentation, and verifies the saved agenda after reload. It also opens the presentation detail, renames the presentation, and saves a presenter assignment.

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

The canonical changed-file router selects basic (24 cases), cross-Tenant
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

## Forms UI integration and source identity

The actor-replacement consumer checks the producer merge tree against the
reviewed PR head tree before running any browser case. When the integration
branch has moved, synchronize the feature branch, rerun the checks on the new
PR revision, and retain the previous admission receipt as incomplete.

For the Forms branching designer, run 49090759655 attempt 1 used producer
`d42d7b10519d253dc0e5fd4260b87f3600d2cad0` with tree
`238a19356909cf9c032b191fcef767982f546eac`. Its reviewed head was
`b2d78e949fd1b6b3dfe3312cc8482638a3493194` with tree
`a7f3d06cb739b6e771f167d22f5fb61ff0a65794`. The actor receipt reports
`INCOMPLETE / ADMISSION`. The basic and cross-Tenant profiles from that run
have their own receipts. They provide no actor-replacement acceptance.
