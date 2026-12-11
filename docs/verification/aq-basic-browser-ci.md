# Basic AQ browser CI qualification

The supplemental PR CI job reuses the exact same-run Angular and .NET runtime
artifact and the existing isolated Compose harness, with migrated disposable
PostgreSQL and a loopback-only browser. Synthetic accounts, capability grants,
Events, forms, public program, survey links and feedback are created through
existing authorized HTTP routes. Only the Test stack enables public surveys.
No new production seed or endpoint is introduced.

The fixed manifest runs eight existing cases in Chromium and WebKit mobile
viewport projects (16 executions): four authoring/QR/template cases, three
guest/receipt cases and one protected feedback reconnect case. The existing
cross-Tenant authoring case still requires a distinct multi-Tenant fixture;
it is not deleted or weakened, and this single-Tenant lane does not claim it.
Durable Export and public conditional branching remain outside this lane.

The report validator rejects missing cases, retries, skips, unexpected results,
duplicates and runner errors. The host requires successful harness cleanup
and the existing before/after runtime image evidence. Only a finite receipt
is published. Private reports and process output are not uploaded.

Relevant AQ and Forms changes select this lane. The ordinary required status
check names, existing tests and repository protection remain unchanged.
The browser job is supplemental during initial qualification; a green job
does not establish school/pilot/production approval, numerical performance,
physical device/QR testing or complete extension acceptance. RELEASE_NO_GO.
