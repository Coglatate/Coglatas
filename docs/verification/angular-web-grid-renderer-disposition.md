# Angular Web grid renderer qualification

Retain `ag-grid-angular@37.0.0` and `ag-grid-community@37.0.0` behind `AppDataGrid` for the six existing grid consumers. The current routes use flat result sets, feature-owned filters and page or cursor boundaries. Keep TanStack Table and Virtual available for evaluation when a specific headless or hierarchical requirement cannot be met with the retained Community adapter and native controls. This decision remains open for review, with migration parity tracked separately. [Grid qualification #3722](https://github.com/Coglatate/Coglatas/issues/3722) [Grid migration #3736](https://github.com/Coglatate/Coglatas/issues/3736)

## Product evidence

Source `2e475c749c75306352033bcff0883fb471912342` has six product consumers. Community is the default renderer for all six. Workspace Members, Audit, Admin Invites and Files still have a target-limited Syncfusion switch. Project Tasks and AQ Presentations already use Community exclusively. [Adapter contract](../../frontend/src/app/shared/grid/app-data-grid/app-data-grid.types.ts) [Actual adapter](../../frontend/src/app/shared/grid/app-data-grid/app-data-grid.component.ts)

| Consumer | Behavior to preserve |
| --- | --- |
| Workspace Members | Authorized roster rows, feature-owned localized filter, local paging and sorting, stable identities, role badges and permitted actions. |
| Admin Audit | Bounded authorized search results, local paging, custom badges and actions, sticky header, row activation and identity-bound focus/scroll restoration after the detail drawer closes. |
| Admin Invites | Local paging of bounded authorized invites and a guarded Revoke action for Pending rows. Omitted column sortability currently resolves differently between the two adapters. |
| Files | Existing server-page and search results, local selection by file identity, distinct select-page and select-all-results commands, authorized row actions and inspector focus. |
| Project Tasks | Project-owned task rows, local paging, custom stage, status and action cells, distinct mobile cards. |
| AQ Presentations | Feature-owned cursor append, bounded scrolling, already-loaded rows during subsequent loads, and stable authorized action cells. |

The default adapter has keyboard/IME event guards, long-cell handling, stable IDs, custom cell precedence and local paging. Its public `page`, `error`, `emptyState`, and `permissionDenied` inputs and normalized `pageChanged`, `sortChanged`, and `filterChanged` outputs are not implemented in the Community path. No current product consumer relies on those properties or outputs. Keep the shared contract in scope for #3736, including a deliberate decision on sortable defaults and mapping the neutral `filter: 'text'` option if used. Use the existing feature API/query owners. The grid migration must preserve authorization, scope clearing and one action per event independently of renderer selection. [Shared contracts #3733](https://github.com/Coglatate/Coglatas/issues/3733)

The Audit and AQ sticky headers keep column context visible. No current consumer supplies pinned data rows or hierarchical row data. AllCommunityModule includes Community row-pinning support, while built-in context-menu pinning and Enterprise row models are outside this evaluation. Community client-side display can receive the existing Files server page or AQ cursor results through `rowData`; there is no requirement to move fetching into a vendor row model. A headless candidate still needs app-owned markup, focus, state, keyboard and rendering rules. [AG Grid row models](https://www.ag-grid.com/angular-data-grid/row-models/) [AG Grid row pinning](https://www.ag-grid.com/angular-data-grid/row-pinning/) [TanStack Angular Table](https://tanstack.com/table/latest/docs/framework/angular/quick-start) [TanStack virtualization](https://tanstack.com/table/latest/docs/framework/angular/guide/virtualization)

## Edition and bundle boundary

The resolved Community Angular wrapper and core both ship MIT notices and use matching versions. Community's pinned dependencies include `ag-stack@37.0.0` and `ag-charts-types@15.0.0`, with MIT metadata. The app registers `AllCommunityModule` and the architecture guard rejects Enterprise imports. Neither the commercial Syncfusion rollback path nor an Enterprise module is part of the decision. [Current license and distribution inventory](angular-web-ui-license-inventory.md)

The TanStack diagnostic used the exact registry tarballs below, verified against npm SHA-512 and their included MIT notices. The table wrapper accepts Angular `>=19` and the virtual wrapper Angular `>=20.0.0`. The checked-in Angular pin was `22.3.4`; the probe used the same existing compiler and runtime. The TanStack packages are outside the product dependency graph.

| Package | Version |
| --- | ---: |
| `@tanstack/angular-table`, `@tanstack/table-core` | `9.3.8` |
| `@tanstack/angular-virtual` | `6.2.4` |
| `@tanstack/virtual-core` | `3.22.2` |
| `@tanstack/angular-store`, `@tanstack/store` | `0.11.3` |

The existing hosted frontend `f338426750915aaba9a7153bc8dc4b3143cb2175` emitted a primary Community-marked chunk of 1,385,692 raw bytes and 387,862 gzip bytes. Its separate Syncfusion-grid-marked chunk measured 2,328,762 raw and 525,235 gzip bytes. Markers include host and dependency code with shared chunks elsewhere, so these measurements cannot isolate library cost or predict savings. The limited rollback flag can still download the eager Community registration before lazy-loading the alternate grid. Measure selective Community registration as a separate change with retained route and focus coverage. [Hosted build](https://github.com/Coglatate/Coglatas/actions/runs/51976363796) [AG Grid modules](https://www.ag-grid.com/angular-data-grid/modules/)

## Local comparison

The current product source passed 192 tests in six targeted Angular files covering the shared options and Workspace Members, Admin, Files, Project Tasks, and AQ management. The backend is outside this unit run. The separate comparison uses a synthetic row generator and a production AOT bench on the same Angular runtime. One route mounts the actual `AppDataGrid`, and another mounts an app-owned native table using TanStack Table and Virtual. The dry run uses a fixed 128-row set comparable to the existing Audit smoke fixture and a 1,000-row stress set for client-visible rows. The latter does not change any product bounds. [Current Audit browser fixture](../../tests/ui/angular-smoke.spec.ts)

```powershell
npm --prefix frontend test -- --include='**/app-data-grid.adapter-options.spec.ts' `
  --include='**/task-table.component.spec.ts' --include='**/files-page.issue-337.spec.ts' `
  --include='**/workspace-members-page.component.spec.ts' --include='**/admin-ui.spec.ts' `
  --include='**/aq-management.spec.ts'
```

The Chromium `156.0.8078.4` comparison on Windows used Playwright `1.64.1` at 1366 × 768. Each cell summarizes five alternating-order runs after one warm-up, with fresh browser contexts, a loopback static host, and no HTTP API calls or server data. `Ready` measures navigation to the first visible titled row. `Scroll` measures scrolling to the final titled row with the header still fixed. The times include harness and renderer initialization. There is no basis for a real-route performance budget from this sample.

| Input rows | Renderer | Ready p50 / p95 (ms) | Scroll p50 / p95 (ms) | Initial / final mounted rows |
| ---: | --- | ---: | ---: | ---: |
| 128 | AppDataGrid Community | 287 / 345 | 41 / 43 | 23 / 23 |
| 128 | TanStack diagnostic | 119 / 130 | 12 / 32 | 24 / 23 |
| 1,000 | AppDataGrid Community | 286 / 294 | 33 / 40 | 23 / 23 |
| 1,000 | TanStack diagnostic | 117 / 139 | 11 / 36 | 24 / 23 |

The scratch routes fetched 1,973,125 raw JavaScript bytes / 519,501 gzip for AppDataGrid and 243,535 raw / 77,598 gzip for TanStack, including the same 149,663 raw / 49,432 gzip bytes of shared JavaScript. The Community path includes the actual adapter, app localization, styles and `AllCommunityModule`. The TanStack path implements the smaller diagnostic surface. Either route fetched only its own renderer, and the licensed Syncfusion chunk was never requested. These figures measure two implementations in this fixture and do not predict shipping bundle savings.

Both rendered a simulated 50-row cursor append and kept the previously loaded rows. A separate behavior run checked table paging/sort, feature-owned filtering, selection identity across pages, long Japanese labels, disabled actions, Enter/Space, and a synthetic composing Enter. The Community action button lost focus after an Enter command updated the fixture host. Focusing the button again let Space emit exactly one action. The TanStack diagnostic retained focus. This identifies a focus case to verify on preserved-row product actions and inspector return before grid migration. The themed Chromium axe scan found zero automated violations on both synthetic routes and flagged manual follow-up for `aria-hidden-focus` in Community and `color-contrast` in TanStack. Raw run data and exact tarball evidence remain available for review.

## Migration gates

Keep vendor types behind the component. Add the missing shared state and event parity intentionally, then verify each consumer with the real backend and actor matrix. Keep AQ cursor and Files server paging in their existing feature owners. Preserve custom action rendering and keyboard/focus behavior in both desktop and mobile layouts. Remove the grid switch and alternate source after verified parity in a reviewed PR, with rollback through the previous qualified artifact. Audit shared Syncfusion transitive packages, CSS, fonts and license activation only after their other consumers are retired. [Baseline #3719](https://github.com/Coglatate/Coglatas/issues/3719) [Retirement #3738](https://github.com/Coglatate/Coglatas/issues/3738)

The local diagnostic does not constitute the real actor matrix, accepted performance budget, native IME proof, cross-engine accessibility audit or product adoption. Discovery changes no runtime and needs no runtime rollback.
