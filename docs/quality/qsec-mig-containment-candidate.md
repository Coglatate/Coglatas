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

## Active governance policy and branch qualification

The earlier drift observation compared the retired canonical policy with the
current trust registry. Publication Readiness actually invokes
`check-workflow-trust-boundaries-upper-bound.rb`, which derives its permission
policy from the self-contained v2 registry. Therefore no canonical allowlist
entries need to be added; the existing seven unrelated entries remain
unchanged. Actual hosted validation is still required.

For #2633, Publication Readiness, workflow static analysis, and the restored
Frontend Static Analysis run on the exact retirement branch. The temporary
branch triggers must be removed before Main merge. They use read-only hosted
jobs and do not invoke the retired analyzers. This permits qualification
without opening a PR that might trigger still-unverified service-side
automatic analysis. Existing frontend baseline/configuration is preserved.
A nonempty, real lint execution and an unmodified debt ceiling are required;
a failing lint run is not waived. Existing excluded frontend files still
need scope review.

The locked inspection workspace lists MIT or Apache-2.0 for all ten direct
development tools. The dependency metadata includes one missing license
(svg-tags 1.0.0; upstream MIT notice identified at
https://github.com/element-io/svg-tags/blob/master/LICENSE) and an LGPL-2.1+
entry, so complete transitive license/notice and exact package verification
remains open. No new dependencies or subscriptions are introduced here.
