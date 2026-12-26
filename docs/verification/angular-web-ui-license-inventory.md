# Angular Web UI license and asset inventory

Discovery for [#3720](https://github.com/Coglatate/Coglatas/issues/3720) under the [owner decision in #3718](https://github.com/Coglatate/Coglatas/issues/3718). This record inventories existing dependencies and assets under the program's admission policy. The comparison starts from the [Angular Web modernization baseline](angular-web-modernization-baseline.md).

## Source and artifact revisions

| Evidence | Source revision | Result |
| --- | --- | --- |
| Main source, app and Storybook artifacts | `f338426750915aaba9a7153bc8dc4b3143cb2175` | The downloaded frontend archive's internal marker matches the source revision. It contains 121 app files and 273 Storybook files. Both trees contain the same six Syncfusion stylesheets, 764,485 raw bytes per tree. [Main CI run](https://github.com/Coglatate/Coglatas/actions/runs/51976363796) |
| Main source SBOM | `f338426750915aaba9a7153bc8dc4b3143cb2175` | Checked the CycloneDX, SPDX and normalized projection hashes against the run metadata. The formats include 3,082 and 2,958 components respectively. [Source SBOM run](https://github.com/Coglatate/Coglatas/actions/runs/51976363590) |
| Integration source and local app build | `385afd955d2da52c02fcbbb2c134a9b95b4473d2` | All five npm lockfile hashes and 15 Angular asset declarations match the main baseline. The local production configuration build and CSS sanitation passed with existing style-budget warnings. Its six Syncfusion CSS files match the archived main app by SHA-256. The integration source contains a frontend style change. The hosted JavaScript, Storybook and SBOM evidence in this record remains bound to the main revision. |

## License and edition disposition

The report lists lockfile locations, versions, integrity fields, metadata-based license categories, direct dependencies and development-only flags. Counts represent lockfile locations, including nested copies.

| npm lockfile | Locations | Permissive metadata | Conditional vendor | Prohibited metadata | Review required | Unknown |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `frontend/package-lock.json` (maintained app and Storybook) | 1,213 | 1,118 | 73 | 13 | 9 | 0 |
| `coglatas-frontend/package-lock.json` (separate Angular and Storybook workspace) | 1,187 | 1,160 | 0 | 13 | 14 | 0 |
| Root `package-lock.json` | 10 | 7 | 0 | 2 | 1 | 0 |
| `scripts/ci/sonar-operational-coverage-tools/package-lock.json` | 56 | 50 | 0 | 0 | 6 | 0 |
| `tools/frontend-inspections/package-lock.json` | 299 | 289 | 0 | 1 | 8 | 1 |

- **Syncfusion Essential Studio.** The maintained app directly resolves `@syncfusion/ej2-angular-gantt@34.2.8`, `@syncfusion/ej2-angular-grids@36.1.31`, `@syncfusion/ej2-angular-inputs@36.1.30` and `@syncfusion/ej2-angular-popups@36.1.28`. All 73 Syncfusion locations occur in this workspace. Each exact direct npm distribution identifies Essential Studio in its README and points to separate license text. The four tarballs do not ship the referenced top-level license file. Conditional Community terms and commercial editions are ineligible as modernization replacements. The exact entitlement for existing installations is outside this inventory. [Third-party notices](../../THIRD_PARTY_NOTICES.md) [Vendor Community terms](https://www.syncfusion.com/products/communitylicense)
- **AG Grid Community.** The exact `ag-grid-angular@37.0.0` and `ag-grid-community@37.0.0` registry archives match npm integrity and include MIT license text. The Angular wrapper requires the matching Community version. The Community package depends on `ag-stack@37.0.0` and `ag-charts-types@15.0.0` with MIT lock metadata. The five locks contain no Enterprise entry. The application registers `AllCommunityModule`, and the Architecture Guard rejects Enterprise imports. Preserve the Community notices and asset attribution. [AppDataGrid](../../frontend/src/app/shared/grid/app-data-grid/app-data-grid.component.ts) [Architecture Guard](../../frontend/scripts/check-architecture.mjs) [Vendor license boundary](https://www.ag-grid.com/eula/community/)
- **Unresolved and existing tooling.** The maintained lock has 22 non-Syncfusion locations requiring review, of which 21 are marked development-only. The remaining `fetch-cookie@2.2.0` uses Unlicense metadata outside the default allowlist. The MPL entries and related development tooling are tracked separately. Compound SPDX expressions, licenses outside the allowlist and the unidentified tooling license remain review items. Assess the exact distributed terms and whether the artifact ships the package before making a disposition. This discovery does not alter existing tooling. [#3762](https://github.com/Coglatate/Coglatas/issues/3762)

## Runtime, styles and retirement evidence

- **Runtime and build references.** The source search reports file paths for Gantt, data grid, uploader/input and popup references, lazy loading, feature flags, locale/theme setup, asset copies, activation and CSS scripts, Docker, licensed CI, SBOM and regression tests. The inventory reports paths and selected artifact markers without copying source lines, credential material or asset payloads.
- **Shipped assets.** App and Storybook each contain the Material3 CSS under `assets/vendor/syncfusion/` for base, grids, treegrid, layouts, popups and Gantt. The base CSS embeds an `e-icons` TTF payload of 191,480 decoded bytes. The maintained app's main CSS includes an `agGridQuartz` WOFF2 payload of 8,652 bytes. Both decoded fonts match their installed vendor CSS by SHA-256. The six sanitized Syncfusion files contain no external CSS URL host. The report also inventories source public and Storybook assets, fonts and inline data without treating file extensions, emitted notice text or marker absence as proof of provenance or package exclusion.
- **Removal boundary.** Retire the grid, Gantt and input/popup usages under their own contracts and regression checks before removing the remaining packages, lazy paths, styles, embedded vendor fonts and activation paths. Bare `@syncfusion/ej2-grids` is still a transitive dependency of Gantt, TreeGrid and FileManager. A renderer migration alone cannot establish complete removal. Reconcile Angular/Storybook asset lists, CSS sanitation, license activation, Docker and applicable CI checks only after the remaining consumers and artifacts are verified. [Grid #3736](https://github.com/Coglatate/Coglatas/issues/3736) [Gantt #3737](https://github.com/Coglatate/Coglatas/issues/3737) [Inputs and popups #3735](https://github.com/Coglatate/Coglatas/issues/3735) [Retirement #3738](https://github.com/Coglatate/Coglatas/issues/3738)

## Reproduce the inventory

Run from the repository root with Git and the pinned Node.js version. The first command reads the selected Git tree, regardless of working-tree changes.

```powershell
node frontend/scripts/inventory-web-ui-licenses.mjs --revision 385afd955d2da52c02fcbbb2c134a9b95b4473d2 > web-ui-source-inventory.json
node --test frontend/scripts/inventory-web-ui-licenses.node-test.mjs
```

Download the artifacts from the linked runs using repository-authorized access. Extract the frontend tar to the supplied artifact root, preserving the producer's paths and marker.

```powershell
node frontend/scripts/inventory-web-ui-licenses.mjs --revision f338426750915aaba9a7153bc8dc4b3143cb2175 --artifact-root extracted-frontend > web-ui-hosted-inventory.json
python scripts/ci/verify_sbom.py verify-hashes --metadata sbom-source/metadata.json
```

Compare the SBOM metadata's `repositoryCommit` and `runIdentity` to the source revision and run before attaching the results. The source SBOM inventories the repository and is separate from a browser artifact or image SBOM. The optional artifact scan rejects a different source marker and reports file hashes and vendor markers from the app and Storybook outputs. It is an inventory, not a proof that minified output contains no third-party code.

The report does not admit packages or change application, server authority, test, license, or deployment paths. This read-only candidate needs no runtime rollback. A separate reviewed disposition is required for uncertain existing licenses and assets, and each migration candidate needs its own exact-revision package, artifact, SBOM and quality evidence.
