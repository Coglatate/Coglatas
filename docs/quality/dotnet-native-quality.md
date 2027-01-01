# .NET-native quality foundation

Coglatas is moving its maintained application and test tooling toward a .NET-first stack.
This document records the quality controls that can be adopted before the Avalonia UI exists.

## Scope of this stage

This stage deliberately does not introduce Avalonia packages or migrate the existing xUnit 2
suite to xUnit 3 / Microsoft.Testing.Platform. The existing suite is large and remains the
authoritative regression set while the lower-risk quality controls are introduced first.

The stage adds:

- ArchUnitNET architecture tests, distributed as NuGet packages;
- Coverlet collection through the existing `coverlet.collector` NuGet dependency;
- ReportGenerator as a repository-local .NET tool restored from NuGet;
- GitHub Actions coverage summaries and artifacts generated without Node.js.

## Architecture contract

The initial dependency rules mirror the current project references:

- Domain must not depend on Application, Infrastructure, or Web.
- Application must not depend on Infrastructure or Web.
- Infrastructure must not depend on Web.

The rules are intentionally small. They establish a ratchetable architecture boundary without
trying to encode future Avalonia-specific layering before those projects exist.

## Coverage policy

Coverage is collected from the normal PostgreSQL-backed CI test lane. ReportGenerator publishes
a GitHub job summary and an artifact.

This stage does not fail the build on a percentage threshold. A threshold should be introduced
only after a trustworthy baseline has been measured on main, so existing debt is not mistaken
for a regression.

## Wave 0 measurement and configurable checks

Measure cyclomatic complexity with the pinned SDK's CA1502 analyzer. Run
`dotnet build src/Coglatas.Domain/Coglatas.Domain.csproj -c Release -p:CustomAfterMicrosoftCommonTargets=<absolute-path-to-roslyn-complexity.targets>`.
The analyzer's default limit is 25. Select an approved `CodeMetricsConfig.txt`
with `-p:Wave0CodeMetricsConfig=<absolute-path>` and add `-warnaserror:CA1502` to
enforce it. The measurement target lives under `scripts/quality`.

The TypeScript source quality workflow measures the tracked active Angular
TypeScript source, excluding test and declaration files. It records per-function
cyclomatic complexity and a nesting score, and counts syntactic blocks with
identical tokens across at least 100 tokens and 10 source lines. Matching ignores
comments and whitespace. The nesting score measures common control-flow nesting
and short-circuit operators. Partial-clone detection, literal normalization, and
equivalence to Sonar's cognitive complexity remain open. Run
`node scripts/quality/measure-typescript-quality.mjs [limits.json]` after a locked
frontend restore. A policy supplies integer ceilings for `cyclomatic`, `cognitive`,
and `duplicateBlocks`. The PR workflow reports measurements while thresholds
await approval.

The operational coverage workflow retains the original and normalized LCOV for
each serial lane. Normalization sorts records and standardizes path separators and
line endings while retaining line hits and native branch and function identifiers.
Pass a policy to `node scripts/ci/run-operational-coverage.mjs [minimum.json]`
to enforce the `line`, `branch`, and `function` minimums in basis points.

The Linux OpenCover changed-code inventory accepts an optional `--limits` file
with `minimumFullyVisitedBasisPoints` and `maximumUnclassifiedBasisPoints`.
A changed C# start line counts as fully visited when every measured sequence
point on that line was visited. The report retains unmapped lines and rejects
a changed scope with zero mapped lines when limits are supplied.

## Follow-up stages

After this foundation is stable:

1. migrate the test runner to xUnit v3 + Microsoft.Testing.Platform v2;
2. add a coverage ratchet or changed-code gate from a measured baseline;
3. add Avalonia.Headless tests when the Avalonia projects exist;
4. add UI-specific architecture rules for UI.Core and platform adapters.
