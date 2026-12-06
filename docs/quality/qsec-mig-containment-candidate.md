# QSEC-MIG-01 / 03 — Containment and independent coverage candidate

Status: **UNQUALIFIED / DO NOT MERGE**. Parent: #2633. Source Main: `fe9576cfe2544c9b0cf36a94897c842478148a8e`.

This source candidate removes the two scanner workflows, isolates the Qodana-only
acquisition check, and retains native coverage producers behind manual dispatch.
It is not an operational shutdown receipt, an approved replacement SAST, or a
required quality gate. Do not publish a branch or open a PR until the owner has
disabled the original workflows and checked Default Setup/Automatic Analysis.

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
- Existing CodeQL-specific governance exceptions, active documentation, Spec,
  SAST replacement, historical findings, full tool licensing, and release
  requirements still require reconciliation. Third-party SARIF upload and its
  inventory remain unchanged.

The old analyzers must remain disabled throughout qualification. Run allowed
tests and compare only to retained historical evidence; no new retired scans.
If coverage, required checks, or evidence are unavailable, do not claim a pass.
