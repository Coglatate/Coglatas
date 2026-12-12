# Static analysis strategy

## Responsibility split

| Tool | Role | Execution |
| --- | --- | --- |
| ESLint + angular-eslint | Maintained Angular Web / TypeScript quality checks | Retirement candidate: actual hosted enforcement executes, but the existing ceiling fails; Main still has suspended enforcement. |
| Stylelint | Maintained Web CSS and SCSS quality checks | Retirement candidate: actual hosted enforcement executes, but the existing ceiling fails; Main still has suspended enforcement. |
| ReSharper InspectCode CLI | Fast JetBrains inspection lane for .NET pull-request feedback | Every PR; runs only when .NET/config inputs changed, scopes ordinary changes to affected projects, reports `WARNING` or higher with solution-wide analysis and duplicate Roslyn analyzer execution disabled, and fails on findings in files changed by the PR |
| Qodana Community for .NET | Deep JetBrains/ReSharper repository inspection and project-model validation | Trusted `main` pushes and manual dispatch; full repository scan with strict Critical/unresolved/project-model guards |

The historical convergence policy prioritized .NET/security/performance work before
Avalonia/ProjectIDE implementation and suspended repository-managed
ESLint/angular-eslint/Stylelint enforcement to manage existing lint debt.
**That suspension does not deprecate the Angular Web product.** Angular Web
is an actively maintained frontend alongside a separately gated Avalonia
Desktop target. The lint toolchain and baseline remain in the repository; their
retention does not constitute an executed quality gate. Restoring enforcement
requires a separate reviewed change with scoped debt triage and real CI evidence.


## Frontend lint debt baseline

`tools/frontend-inspections/baseline.json`, the ESLint/angular-eslint
configuration, and Stylelint-related inspection tooling remain retained, but
Main has suspended enforcement; the retirement candidate restores actual execution without changing the baseline.

The migration candidate installs the three existing locked dependency trees
using the repository strict npm policy and executes `lint:frontend:enforce`.
No baseline or analyzer-exclusion expansion is included. The historical
report-reader HTML, spec and TS exclusions remain existing gaps; their review
is required before claiming complete frontend scope. The initial actual run
failed 159 existing rule ceilings; the exact Main control also exceeded
159 ceilings. Native per-rule reconciliation succeeded on e9298f7b; inherited debt remediation is tracked in #2670. Candidate delta repair remains subject to real CI. The failed result is not a passing quality gate.

At retirement revision `a593b957`, the audited Main `39366948` control
measured 82,744 ESLint and 3,445 Stylelint findings (159 over-ceiling
rules). Candidate lint measured 82,728 and 3,044 findings (148
rules). Both actually executed and failed the retained ceilings. The
Angular production build and 176 test files / 2,361 tests passed.
See #2670 and #2633 for remaining debt and exact-source evidence.

The frontend debt baseline must not be increased, suppressed, or silently
renamed to manufacture a green result. Re-enabling enforcement should be
addressed through a separate, reviewed plan with an explicit owner, debt
inventory, negative/positive tests, and real CI qualification. No workflows,
required status checks, thresholds, or debt budgets change in this document.

## Scanner retirement and independent coverage (#2633)

SonarCloud and CodeQL analysis are being retired under the owner's license
decision. Do not restore their workflows, download the scanner or CLI, or
request replacement entitlement without an explicit owner decision. GitHub
Code Scanning is distinct from CodeQL; the existing Qodana upload-only SARIF
integration and inventory remain subject to separate eligibility review.

Historical activation instructions and past measurement decisions are retained
in [the pre-retirement revision](https://github.com/Coglatate/Coglatas/blob/fe9576cfe2544c9b0cf36a94897c842478148a8e/docs/quality/static-analysis-strategy.md).
They are historical evidence, not instructions to resume analysis.

The full manual independent coverage candidate retains native Windows/Linux
.NET, Angular, Python, GCP, Node/Pilot and operational measurement and
evidence checks. Product coverage is restricted to C# and active Angular
product source. Operational/test coverage is diagnostic only; it has no
percentage target. The separate [product-native qualification](https://github.com/Coglatate/Coglatas/actions/runs/48500670347)
on `a71f54fa` passed the Windows portable (160 tests), Linux full
backend (4,701 tests) and Angular (2,361 tests) cohorts without
Python/Node/GCP coverage instrumentation. Native records and receipt
bindings were independently verified from the three downloaded archives.
The retirement candidate adopts the tested producers and evidence binder
in `.github/workflows/product-coverage-quality.yml`, with a manual-only
reviewed ancestor SHA input and no automatic branch trigger. The exact
Angular test counts are a frozen migration guard, to be reviewed when the
test population changes. See
[qsec-mig-product-coverage-adoption-20261210.md](qsec-mig-product-coverage-adoption-20261210.md).
The full manual workflow and its historical report obligations are not
deleted or waived. The four previously reviewed source, coverage and duplication scope values
are preserved in `governance/quality-analysis-scope.properties`. They are
migration inputs, not an enforced gate. Scanner-free measurement is
unqualified until actual exact-revision evidence passes. Replacement SAST,
frontend lint enforcement, new-code coverage and duplication gates remain
NOT_EVALUATED where no qualified producer exists. Do not report a pass for
missing evidence or reduce requirements without owner approval.

## Pull-request merge gates

The six existing required contexts remain unchanged: build-test, frontend-test,
security-scan, publication-readiness, functional-fast, performance-fast. Native
Main squash merge queue and existing functional, runtime and security checks
remain in force. Pull-request workflows receive no write-permission exception
for the retired scanner. The reviewed third-party SARIF publisher is restricted
to its upload-only action path on existing trusted lanes.

The frontend static-analysis candidate executes the actual lint ratchet;
QSEC-MIG-04 remains unqualified until hosted evidence succeeds. No SAST coverage equivalence, final migration approval or
release readiness is established by this source retirement. Affected
admission must remain held until the replacement and residual-gap policy
are qualified. See #2633.

## Main build parallelism

Main CI intentionally has no workflow-level concurrency gate. Build producers receive their own cancel-in-progress concurrency groups so a new main push can start building immediately even while an older main run is still finishing long-running analysis or acceptance consumers.

Main CI runs the authoritative .NET and licensed frontend producer jobs concurrently. The .NET producer also enables MSBuild project-graph parallelism instead of forcing `-m:1`. A small assembler job waits for both producer artifacts, verifies exact source-SHA stamps, builds the final runtime image once, and republishes the existing combined `main-build-artifacts` contract for downstream consumers.

## PR versus main CI

`.github/workflows/ci.yml` is pull-request-only and contains the ReSharper fast lane. It does not run on `main` pushes.

`.github/workflows/main-build-artifacts.yml` is the trusted main-only `Main CI` build/artifact hub. It has no ReSharper job. Main validation fans the trusted build out to Main Test, Main Frontend, Main Security, Qodana Community/Cloud, Performance, real-backend E2E, and image SBOM consumers.

## Pull-request routing and build redistribution

`.github/workflows/ci.yml` evaluates the changed-file graph exactly once in the `CI preflight + route` job. Its routing outputs are passed to the backend and frontend producer jobs, which proxy the relevant values to their dependent required checks. Downstream jobs do not rerun `scripts/ci/route-main-ci-changes.sh`.

The PR workflow centralizes reusable build outputs before downstream checks consume them:

- `dotnet-build` produces the authoritative Release `bin/Release` and `obj` trees once, plus a SHA stamp. `build-test`, ReSharper, and PR security contract validation consume that exact artifact instead of recompiling the ordinary backend graph.
- When SEC-01 / AV-MIG contract validation is routed, the producer runs `dotnet-getdocument` against the already-built `Coglatas.Web.dll` under the synthetic Test-only boundary and publishes the generated OpenAPI document as a separate SHA-stamped artifact; it does not recompile the solution. The PR `security-scan` verifies and executes against the redistributed backend/OpenAPI outputs instead of regenerating the contract. Main keeps the two-pass build-aware deterministic contract generation.
- `frontend-build` installs the Angular dependency graph once for build production, creates the production `frontend/dist/coglatas-web` output and routed Storybook static output, and publishes them as one SHA-stamped artifact. `frontend-test` restores those outputs; production-build and Storybook rebuild workers are disabled there, and Playwright is told to reuse the redistributed host build.

Runner-local package stores are intentionally not redistributed. Consumers may still perform lightweight NuGet/npm installs needed by test or scanner tooling; the expensive compilation outputs are the artifacts being shared.

## ReSharper pull-request policy

`.github/workflows/resharper_pr.yml` is the fast .NET inspection lane. It runs on every pull request targeting `main`, but skips the expensive analysis when the diff contains no .NET source, project, solution, SDK, NuGet, ReSharper, or MSBuild configuration inputs.

The PR workflow builds the Release .NET graph once in the `dotnet-build` producer, packages the resulting `bin/Release` and `obj` trees with an exact-revision SHA stamp, and publishes that archive once per workflow run. `build-test` and the ReSharper reusable workflow consume the same artifact rather than repeating compilation; consumers may perform a lightweight NuGet restore when runner-local package files are required. The ReSharper workflow pins `JetBrains.ReSharper.GlobalTools` to version `2026.3.0.2`, which supports .NET 11 and C# 15; ordinary C# changes are mapped to their owning projects and passed to `InspectCode` with `--project`, while repository-wide MSBuild/ReSharper configuration changes fall back to the full solution. InspectCode runs with `--severity=WARNING`, `--no-swea`, `--no-build`, and `RunAnalyzers=false`. Compile correctness and Roslyn analyzers remain covered by the authoritative producer/build-test path, while trusted `main` Qodana retains the full build-aware deep inspection. The SARIF guard fails only when a reported issue is located in a file changed by the pull request. The full SARIF report is retained as a short-lived workflow artifact. The lane uses read-only repository permissions and no JetBrains license secret.

## Qodana policy

Qodana uses the `qodana.recommended` profile and additionally enables all inspections whose default JetBrains severity is `ERROR`, `WARNING`, or `WEAK WARNING`. Generated output, dependency directories, test artifacts, runtime data and the inactive legacy frontend scaffold remain excluded; first-party source and tests remain in scope.

Qodana is the trusted-main deep lane rather than the pull-request fast lane. Every main push enters through `Main CI` (`.github/workflows/main-build-artifacts.yml`), which restores the trusted build artifact into both the Community and Cloud Qodana lanes; the standalone Qodana workflows remain manual fallbacks. The temporarily disabled schedules remain disabled.

Historical non-critical debt remains visible rather than making the lane permanently red. The post-processing guard still fails on any Critical finding, any unresolved-symbol finding, project-model/restore/build/SDK/package-resolution failure, missing SARIF output, or Qodana execution failure.

## Native evidence completeness (qualification candidate)

`governance/native-coverage-evidence.json` inventories the required native
reports and existing provenance receipts. The verification step checks
their presence, native coverage structure, exact revision and available
producer bindings before retaining a run-bound manifest. It deliberately
does not aggregate incompatible line/sequence-point denominators or
declare a new-code coverage or release gate pass. All thresholds and
replacement SAST remain pending qualified implementations.

## Built-in SDK security analyzer qualification

The retirement diagnostic tests the already pinned SDK's Security analysis
profile with synthetic compile-only CA5394 controls and offline restore.
It captures exact installed license/notice files, analyzer binary hashes and
run identity. The SDK source uses MIT; distributed archive notices are
authoritative. A synthetic pass does not establish product SAST coverage,
an entitlement decision or CodeQL equivalence. Product analysis remains
NOT_EVALUATED pending review and a qualified rule and scope contract.

The initial synthetic SDK diagnostic captured notices but failed before
compilation because its assumed analyzer directory was incorrect. The
candidate now resolves the actual MSBuild Analyzer items and verifies
that their real files belong to the pinned SDK. This is not an independent
license approval or a product SAST result.

The SDK synthetic control and all eight analyzer identity tests passed
on baefa0d0. The initial product inventory candidate uses an isolated
MSBuild compile capture and SARIF 2.1 output with the existing SDK and
solution dependency graph. The five source-project inventory records
actual compiler inputs, exact analyzer hashes, profile and aggregate
diagnostics without publishing raw findings. Its result cannot satisfy
a security or quality threshold until the scope, rule coverage, existing
suppressions, historical finding migration and admission policy are reviewed.

The compiler SARIF reader retains descriptor positions because identical
rule IDs can identify multiple descriptors (SARIF 2.1 sections 3.27.6 and
3.52.5). Indexed results are mapped to the exact descriptor; invalid or
ambiguous references fail closed. Aggregate suppression metadata is
inventory evidence only, not proof of effective rule coverage or approval
of existing suppressions. The actual five-project inventory completed at
`a593b957` and included all 788 tracked C# source files in compiler inputs.
The retained artifact 16379536908 is bound to run 48499227359 and was
independently matched to its archive digest. Compile participation is not
rule coverage. Product SAST adoption, rule mapping, license review and
suppression disposition remain pending.

The next inventory candidate separates Security-category descriptor and
reported-result counts from all-category suppression aggregates. Counts of
suppressed descriptors and suppressed results are different quantities;
neither proves effective rule coverage. Duplicate descriptor IDs are
preserved by index; rule IDs, diagnostic messages, locations and suppression
justifications remain private. Zero counts are inventory observations,
not a security pass.

Roslyn's descriptor suppression flag is normalized from its documented
string representation; contradictory or unknown metadata is refused.
The SDK controls now produce genuine compiler SARIF, including a
synthetic source-suppression fixture, and validate the same reader
used for the product inventory before building the product. Product
suppression policy, source, and thresholds remain unchanged.

At `7fd5f80a`, the five-project SDK inventory successfully executed
and the downloaded receipt was independently matched to the recorded
archive digest. The inventory contains all 788 tracked C# compiler
inputs. It records 475 Security-category descriptor instances across
projects, zero observed descriptor suppression flags, and five reported
Security diagnostics (zero reported suppressed). These are aggregate
observations, not unique-rule coverage or clearance. Disposition,
rule applicability and license review remain open.

## Changed C# coverage inventory (candidate)

Manual independent coverage now accepts an explicit reviewed ancestor SHA.
A scanner-independent metric maps post-image Git changed C# lines to
distinct Linux OpenCover native sequence-point start lines. It reports
visited, fully and partially visited, unvisited and unclassified counts
separately, with no invented 100% for a zero denominator. The receipt is
bound to the current run and native manifest. This is a limited inventory,
not equivalent to the old scanner's executable-line/branch new-code
coverage metric. Full multi-language mapping, denominator policy, approved
thresholds and admission are still NOT_EVALUATED.

Python and web changed-line inventories also use the existing coverage
cohorts and same-run report identities. The historical source/coverage
exclusions are interpreted with a narrowly defined Ant-style matcher.
The original native LCOV DA and Python Cobertura class-line records
are authoritative for this inventory; summary discrepancies are recorded.
Operational converted reports never contribute a second count.
Unclassified lines and non-supported file types prevent any claim of
complete coverage. The proposed threshold remains NOT_EVALUATED.

The changed-line parser distinguishes actual Git binary records from
marker strings inside changed source text. Actual binary/NUL changes
remain refused; partial native receipts are retained on metric failures
without changing the failing job conclusion.

The existing Python native cohort includes the migration's explicit
helper files and regression controls. This reduces the observed
unclassified changed-line gap without treating unexecuted CLI paths as
covered. The exact repeated-line diagnostic uses identical consecutive
nonblank physical line windows (ten lines), language-separated, with
nonoverlapping occurrences and unique physical-line counts. It does not
implement semantic or token-based clone detection, or the proposed 3%
threshold. Both diagnostics require actual exact-head evidence.

The repository-owned shadow policy compares the proposed thresholds only
within their explicitly limited metric families, verifies count arithmetic
and evidence identities, and reports incomplete or no-subject states
without a quality/release PASS. It is not an approved threshold policy
or a replacement required check.

The actual frontend lint invocation also has a temporary exact-branch
native V8 coverage diagnostic for its own runner. Preserve the absolute
ratchet exit status, validate original source ranges and convert using
the existing locked c8 version and exact one-file scope. Retain only
the converted runner LCOV and aggregate receipt, not raw dependency
coverage. Its independent run identity is not combined with the
unified coverage manifest until a same-revision binding is qualified.

For Python SAST, a temporary qualification job inspects the pinned
Bandit 1.9.4 wheel's license, dependency declarations and plugin inventory
without installing or executing it. Its exact release metadata and wheel
digest are recorded in the candidate policy and license registry.
This does not approve the license closure, enable the scanner, or
establish replacement SAST coverage.

The Bandit metadata-only candidate supports the fixed upstream legacy
License header and both wheel notice layouts; it requires the bundled
LICENSE bytes to match the audited publisher Git blob. Missing or
ambiguous declarations/notices are refused. No install, execution or
license-closure approval is implied. Repository retirement boundary
checks include both YAML suffixes and local composite action manifests.

The exact Bandit root wheel passed its license declaration and bundled
publisher LICENSE checks. The next candidate closure inspection uses
wheel-only pip download on Linux CPython 3.13 without optional root
extras; it validates active dependency markers and exact public wheel
hashes, and retains license metadata and notices for individual review.
No package is installed or approved, no scanner is executed, and the
resolved versions remain an unapproved candidate for a future lock.

The inspected seven-wheel candidate is now frozen to exact public wheel
and metadata hashes. Replay only these artifacts, recheck version-specific
PyPI metadata and the active graph, refuse URL/hash/size or availability
drift, and retain unapproved metadata-only status. No implicit dependency
updates or installation. Full license, notice and vulnerability review is
still required before analyzer activation.

The frozen replay verified identical historical wheel metadata and
dependency edges. The next inspection-only review inventories exact
notice bytes and native members, and queries OSV using public package
coordinates only. Advisory matches are aggregate observations; no
scanner, license, security or release approval. Native dependency
provenance and individual terms remain under review.

The native coverage workflow now includes the already qualified actual
lint runner as one disjoint native cohort. Bind its source, converter,
LCOV, lint summary and rule-debt bytes to the exact workflow receipt;
reconcile base-specific counts and reject overlap. The independent
frontend absolute lint gate is unchanged, and the native evidence workflow
also propagates the real lint exit after retaining evidence. Execution
of the integrated cohort still requires exact-head qualification.
