# Security execution reconciliation

Use this independent read-only review when a scheduled workflow cannot report its
own absence. Capture the expected checks and deadlines before looking at the
observed runs. Use the appropriate event and exact candidate for each check.
For a Main or release decision, record the source SHA and each required outcome
separately. A successful SBOM check supplies no credit for other checks.

Run the manual report with
`node scripts/ci/reconcile-security-executions.mjs capture.json`.
The capture contains these fields.

- `asOf` is the UTC observation time. Set `providerAvailable` from the
  independent evidence retrieval attempt.
- `expectations` contains an `id`, exact `sha`, UTC `dueAt` and `deadline`,
  and `applicability` for each event. Use `required` or `not-applicable`.
  Supply a `reason` for an exclusion.
- `executions` contains `checkId`, `runId`, `attempt`, exact `sha`,
  `createdAt`, `completedAt`, and `outcome`. Use separate records for all
  observed attempts. Use a null completion only for `running`. Record scanner
  infrastructure evidence as `tool-error` and a confirmed check failure as
  `failure`.
- `exceptions` contains the exception `id` and inclusive UTC `expiresOn`.
  Copy these values from the effective policy for the candidate.

For an independent scheduled scan sample, use the authenticated read-only
collector with the chosen UTC date, expected Main SHA, and observation cutoff.

```sh
node scripts/ci/collect-scheduled-security-executions.mjs 2026-12-20 60d8e6391917b860414872553b605d6112de35dd 2026-12-21T04:00:00Z
```

This collector covers the daily OSV full inventory (02:43 UTC) and Trivy
repository scan (03:07 UTC). Each observation window ends at the next daily
slot. GitHub exposes workflow creation timestamps, so these windows are
observational and cannot uniquely attribute runs delayed across a slot.
Retrieve every native attempt. A workflow failure without reviewed scanner
evidence is reported as unclassified. Use the manual report for exceptions and
other entry points.

Use the check ID, event window, and source SHA to identify a single incident.
For missed or stale required evidence, an unavailable provider, a failed check,
or an expired exception, record the unresolved verdict and route it to the
security maintainer for same-day triage. Record acknowledgement with the owner
and UTC time. Close the incident only when exact-candidate evidence resolves
it. Preserve the first failed attempt and link the resolving attempt rather
than copying raw logs. Review overdue exceptions with release ownership and use
the existing policy review to decide any change.

The local controls simulate a missed schedule, stale candidate, out-of-service
provider, expired exception, and failed first attempt followed by a successful
retry. For the dry run, treat the first failure as an unresolved incident, then
use the report with both attempts to check that the new evidence can resolve
the same incident while retaining its history. The report is advisory and does
not write an acknowledgement or enforce an admission rule.
