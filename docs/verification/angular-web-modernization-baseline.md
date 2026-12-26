# Angular Web modernization baseline

This records discovery for [#3719](https://github.com/Coglatate/Coglatas/issues/3719), [#3720](https://github.com/Coglatate/Coglatas/issues/3720), and [#3721](https://github.com/Coglatate/Coglatas/issues/3721) under the [owner decision in #3718](https://github.com/Coglatate/Coglatas/issues/3718). The production source and hosted build baseline is `f338426750915aaba9a7153bc8dc4b3143cb2175`.

## Production route inventory

Run `node frontend/scripts/check-av-mig-source.mjs` from the repository root after installing the locked frontend toolchain. The verifier reconciles the [historical route inventory](../migration/avalonia/angular-frontend-inventory.json), [current Web addendum](current-web-wave-inventory-20261019.json), and [AQ Web addendum](aq-web-route-inventory.json) with the current Angular router and source ownership. At the baseline it verified 69 routes, including 66 component-backed screens, two redirects, and the wildcard fallback. The protected App Shell is a parent route. Embedded surfaces such as Project views also require a screen-level mapping because the router exposes a single Project detail path for them.

The existing records cover route paths, component and state ownership, and available authority metadata. Migration acceptance still requires a reviewed route-by-route reference comparison, user action inventory, and viewport and test mapping. The Angular router guards and client capability state cover presentation and navigation. Server use cases remain authoritative for tenant scope, grants, redaction, concurrent edits, and version validation. See the [frontend platform policy](../frontend/platform-policy.md).

## Vendor and artifact inventory

The [license and asset inventory](angular-web-ui-license-inventory.md) records package notices, lockfile classifications, embedded assets and reproducible evidence for #3720.

| Baseline consumer | Exact direct dependency | Evidence and migration issue |
| --- | --- | --- |
| Project Gantt | `@syncfusion/ej2-angular-gantt@34.2.8` | Lazy adapter behind the canonical Gantt contract. Preserve server scheduling authority and both pointer and keyboard edit paths. [#3737](https://github.com/Coglatate/Coglatas/issues/3737) |
| Shared data grid | `@syncfusion/ej2-angular-grids@36.1.31` | Alternate `AppDataGrid` implementation. Compare existing consumers against Community behavior before removal. [#3736](https://github.com/Coglatate/Coglatas/issues/3736) |
| Inputs and overlays | `@syncfusion/ej2-angular-inputs@36.1.30`, `@syncfusion/ej2-angular-popups@36.1.28` | Review direct and transitive use by adapters and style assets. [#3735](https://github.com/Coglatate/Coglatas/issues/3735) |
| Existing Community grid | `ag-grid-angular@37.0.0`, `ag-grid-community@37.0.0` | Lockfile declares MIT for both packages. The frontend lock has no `ag-grid-enterprise` package and the architecture check rejects it at import boundaries. [#3722](https://github.com/Coglatate/Coglatas/issues/3722) |
| Existing UI foundation | `@angular/cdk@22.3.5`, `@lucide/angular@1.96.0` | Lockfile declares MIT and ISC respectively. These are current dependencies. [#3723](https://github.com/Coglatate/Coglatas/issues/3723) |

The active frontend lockfile contains 73 Syncfusion package locations, including repeated nested resolutions. Its four direct packages refer to vendor license text. Treat this as a conditional vendor dependency under the Epic policy. The runtime and build removal scan must cover imports, the feature flags service, `index.html`, the theme service, Angular asset globs, Storybook, activation and CSS sanitation scripts, licensed acceptance workflows, and the tests that govern them. [#3738](https://github.com/Coglatate/Coglatas/issues/3738)

The exact-source [SBOM Security run](https://github.com/Coglatate/Coglatas/actions/runs/51976363590) produced CycloneDX, SPDX, and normalized package metadata. The `main-frontend-build` artifact from [Main CI](https://github.com/Coglatate/Coglatas/actions/runs/51976363796) carries the baseline SHA. Its delivered `frontend/dist/coglatas-web` tree contains 121 files. It contains 107 JavaScript files totaling 14,753,728 raw bytes and seven CSS files totaling 1,080,943 raw bytes. Six Syncfusion CSS assets account for 764,485 raw bytes. Those are directory totals including lazy chunks. A candidate must compare the same emitted artifacts and separately report initial payload measurements under the existing Angular budgets.

`npm audit --json` in `frontend/` reported 10 moderate entries and no high or critical entries at discovery. Preserve the repository's dependency gate and capture a fresh audit for each candidate. Lockfile license fields are inventory inputs. Admission requires package license text, notices, transitive and embedded asset review, and verification of what actually ships.

## Exact-source verification captured

| Evidence | Baseline result | Coverage still needed |
| --- | --- | --- |
| `npm --prefix frontend run test:architecture` on Node 26.15.1 | 80 passed, zero skipped | Run against each candidate. |
| Main CI `functional-full` lane artifacts | Seven first-attempt journeys passed across `core`, `files`, `collaboration`, and `authz-negative`. The authorization-negative lane recorded two passes. | Map the full workspace, role, revocation, and version-conflict matrix to independently verified journeys before claiming parity. |
| Main CI PostgreSQL query regression gate | Small and medium structural evidence passed. The run reports the numerical database duration policy as suspended and `NOT_EVALUATED`. | Capture browser timings under matched fixture size, engine, viewport, and runner. Keep database structural and browser timing claims distinct. |
| Reference design and static Storybook | Exact-reference evidence remains restricted. | Review the route-level comparison before freezing the design contracts. |

The real-stack and structural results belong to the pinned source baseline and [Main CI run](https://github.com/Coglatate/Coglatas/actions/runs/51976363796). They establish coverage for the recorded journeys and metrics on that commit. Accessibility, localization, Linux screenshot parity, browser startup and interaction latency, and browser memory remain open baseline or candidate measurements. Rollback is inapplicable to the read-only discovery in this record.
