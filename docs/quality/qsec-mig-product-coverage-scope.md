# QSEC-MIG-03/07 — product coverage and operational assurance separation

2026-12-10. Owner-directed migration scope correction. Main remains untouched; no admission policy is activated.

- C# production source and active Angular product source/public JavaScript/TypeScript/HTML are the only current product coverage shadow families. The 80% proposal remains unapproved and diagnostic, not a required check. Tests, stories and mocks in the Angular source tree are non-product.
- All audited Python sources are CI, performance, security, quality, testing or deployment tooling. New Python outside the audited operational roots requires scope review rather than silent exclusion.
- Retain Python/GCP and Node native evidence, source provenance, regression tests and security analysis in their own assurance domain. The historical aggregate web inventory and the disjoint product/non-product partitions are retained; never sum them. Python, aggregate web, and non-product web receive no numeric threshold comparison.
- Retire the temporary automatic Python gap measurement and repeated percentage-driven test expansion. Run all 13 existing focused control suites directly, require nonempty test execution and preserve nonzero exit failure. Preserve historical artifacts and the manual independent coverage workflow, pinned dependencies, required-check topology and existing security/quality gates.
- Historical coverage reports are not rewritten. The evidence manifest still requires all existing native report cohorts for a complete manual qualification; missing reports remain missing evidence, not a pass.
- Do not interpret a product shadow comparison as executable-line coverage equivalence, a merge permission, or release approval. Product desktop coverage not represented by a particular native run remains unevaluated. Existing frontend lint, SAST replacement/license review and operational shutdown obligations remain.

The next qualification must exercise the exact changed sources and test the disjoint product/non-product partitions, diagnostic-only state and unknown-path refusal. No SonarCloud or CodeQL reactivation.

## Azure operational Python scope review — 2026-12-13

At reconciliation revision `e1c4aa7a5a740fc31b7517f41cfe055811813b2c`
(Main base `a84edc9174300b1880b90af8765a36bac9dd89fb`), the complete
Git tree contains 270 Python files: 266 in previously reviewed roots and
four exact Azure deployment paths. The new review classifies:

- `deploy/azure/validate-config.py`: rendered deployment configuration validator.
- `deploy/azure/verify-run-command.py`: exact deployment receipt verifier.
- `deploy/azure/test-deploy-config.py`: offline positive/refusal tests.
- `deploy/azure/test-run-command.py`: offline response-layout and receipt tests.

The existing Azure deployment contract executes both test files; its
qualification job succeeded on the reviewed revision. No deployment or
production access is required. The native changed-line inventory accepts
these exact four paths as operational and audits the entire committed
Python tree, rather than just changed or non-excluded paths. Additional
Azure Python paths still require review. Existing historical roots and
coverage/exclusion settings remain unchanged.

The classification is not a coverage measurement. These paths have no
product coverage contribution and no numeric coverage target; absent
native measurement remains unclassified, not a fabricated hit. Product
coverage, full operational measurement, security review and release
admission remain separate. The added regression controls and complete-tree
audit require new-head hosted qualification.
