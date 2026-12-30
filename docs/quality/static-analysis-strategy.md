# Static analysis strategy

## Responsibility split

| Tool | Role | Execution |
| --- | --- | --- |
| SonarQube Cloud | Historical cross-stack analysis evidence | Retired under #2633 |
| ESLint + angular-eslint | Maintained Angular Web / TypeScript quality checks | **Current CI enforcement remains suspended.** `Frontend Static Analysis` publishes a successful SKIPPED marker, not an ESLint PASS. |
| Stylelint | Maintained Web CSS and SCSS quality checks | **Current CI enforcement remains suspended.** The no-op `Frontend Static Analysis` marker is not a Stylelint PASS. |
| ReSharper InspectCode CLI | Fast JetBrains inspection lane for .NET pull-request feedback | Every PR; runs only when .NET/config inputs changed, scopes ordinary changes to affected projects, reports `WARNING` or higher with solution-wide analysis and duplicate Roslyn analyzer execution disabled, and fails on findings in files changed by the PR |
| Qodana Community for .NET | Deep JetBrains/ReSharper repository inspection and project-model validation | Trusted `main` pushes and manual dispatch; full repository scan with strict Critical/unresolved/project-model guards |
| CodeQL | Historical semantic and data-flow analysis evidence | Retired under #2633 |

The historical convergence policy prioritized .NET/security/performance work before
Avalonia/ProjectIDE implementation and suspended repository-managed
ESLint/angular-eslint/Stylelint enforcement to manage existing lint debt.
**That suspension does not deprecate the Angular Web product.** Angular Web
is an actively maintained frontend alongside a separately gated Avalonia
Desktop target. The lint toolchain and baseline remain in the repository; their
retention does not constitute an executed quality gate. Restoring enforcement
requires a separate reviewed change with scoped debt triage and real CI evidence.

ReSharper InspectCode supplies fast .NET pull-request feedback. Qodana runs deeper analysis on trusted Main candidates. Replacement coverage, license qualification, and residual rule gaps are tracked in #2633.

## Frontend lint debt baseline

`tools/frontend-inspections/baseline.json`, the ESLint/angular-eslint
configuration, and Stylelint-related inspection tooling remain retained, but
**GitHub Actions does not currently enforce them**.

`Frontend Static Analysis` intentionally does not install Node/npm dependencies
or execute ESLint, angular-eslint, or Stylelint. It emits a successful
SKIPPED/audit marker solely to preserve the existing CI status-context
contract. Neither that marker nor unrelated required-check success proves the
maintained Web client passes these lint analyzers.

The frontend debt baseline must not be increased, suppressed, or silently
renamed to manufacture a green result. Re-enabling enforcement should be
addressed through a separate, reviewed plan with an explicit owner, debt
inventory, negative/positive tests, and real CI qualification. No workflows,
required status checks, thresholds, or debt budgets change in this document.

## Retired scanner evidence

The owner confirmed that operational shutdown for SonarQube Cloud and CodeQL is complete. Repository configuration, independent coverage, and replacement qualification are tracked in [#2633](https://github.com/Coglatate/Coglatas/issues/2633). Historical findings and prior decisions remain discoverable in the [pre-retirement strategy revision](https://github.com/Coglatate/Coglatas/blob/7eaee4cee8cc2bc1b5529b558580c6c6edd2fdd5/docs/quality/static-analysis-strategy.md). That revision preserves the former setup and troubleshooting instructions as historical evidence.

The [Coverage Quality workflow](../../.github/workflows/coverage-quality.yml) produces independent native coverage with source and run provenance. The historical artifact and helper names retain their original identifiers for evidence continuity. The workflow uses separate qualification lanes for product and operational measurements.

## Pull-request merge gates

Repository-defined pull-request checks use the declared read-only trust boundary. Separately approved SARIF publishers follow the [workflow trust policy](../../governance/workflow-trust-policy.json).

The protected contexts are `build-test`, `frontend-test`, `security-scan`, `functional-fast`, `specification-contract`, and `External PR review signal`. Publication Readiness and ReSharper also report their applicable results. The [required-check contract](../../governance/required-checks.json) defines accepted outcomes.

`Frontend Static Analysis` publishes a skipped marker during automatic validation. Enabling actual lint enforcement for the maintained Angular Web client requires separate qualification and review under #2633.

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
