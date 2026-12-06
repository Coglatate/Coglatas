# QSEC-MIG-01 / 03 — Containment and independent coverage candidate

Status: **UNQUALIFIED / DO NOT MERGE**. Parent: #2633. Source Main: `fe9576cfe2544c9b0cf36a94897c842478148a8e`.

This source candidate removes the two scanner workflows, isolates the Qodana-only
acquisition check, and retains native coverage producers behind manual dispatch.
It is not an operational shutdown receipt, an approved replacement SAST, or a
required quality gate. GitHub metadata confirms the original three workflow IDs are manually disabled.
The owner must still confirm service-side Default Setup/Automatic Analysis and
complete run quiescence before opening a PR or qualifying this candidate.

- The native Windows and Linux/.NET, Angular, Python, GCP, Node, Pilot and
  operational coverage producers retain original test commands, pinned tools,
  source receipts and artifact paths. The .NET build is now independent of the
  external scanner; its actual native instrumentation must be re-qualified.
- The prior approved scope values are retained in
  `governance/quality-analysis-scope.properties`; the replacement gate does not
  yet apply these values. Do not represent them as enforced.
- Legacy coverage artifact and helper names remain temporarily unchanged so
  the existing provenance verifiers can be migrated without false-green results.
- The prior credentialed routing-specific tests are retired in this candidate;
  native coverage, scope, and source tests remain, and the manual workflow is
  statically checked for reintroduced scanner execution or secrets.
- CodeQL-specific PR write exceptions and live strategy/README references are
  removed; the shared action pin is restricted to upload-sarif. Spec, SAST
  replacement, historical findings, full tool licensing, and release
  requirements still require reconciliation. Third-party SARIF upload and its
  inventory remain unchanged.

The old analyzers must remain disabled throughout qualification. Run allowed
tests and compare only to retained historical evidence; no new retired scans.
If coverage, required checks, or evidence are unavailable, do not claim a pass.

## Existing governance drift (not changed by this migration)

The audited Main's GOV-WORKFLOW-PERM-001 canonical write allowlist was empty,
while the workflow trust registry contained eight scoped entries. The strict
validator requires an exact match. This candidate removes only the retired
CodeQL entry, leaving the other seven entries and the canonical policy
unchanged. Their reconciliation must be separately reviewed against the
actual workflow jobs and owner-authorized scopes; do not infer new permission
authorization from the registry alone. A failing guard is not waived.
