# Angular Web route migration inventory

This inventory supports [#3721](https://github.com/Coglatate/Coglatas/issues/3721) under [#3718](https://github.com/Coglatate/Coglatas/issues/3718). It adds route-level ownership and source evidence to the [historical discovery baseline](angular-web-modernization-baseline.md). The sanitized reference classifications are tied to the public product comparison revision `f338426750915aaba9a7153bc8dc4b3143cb2175`.

## Reproduce the inventory

Use the maintained frontend toolchain and locked dependencies. Run the following from the root of the checked-out candidate:

```powershell
npm ci --prefix frontend
node frontend/scripts/check-av-mig-source.mjs
node frontend/scripts/export-web-route-inventory.mjs > "$env:TEMP/coglatas-web-route-inventory.json"
```

The exporter writes one JSON object to standard output and includes the exact checkout revision. It checks the existing Angular route and owner inventories, then requires one [review row](angular-web-route-review.json) for every declared route. Commit changes to the inventory inputs before exporting. The script rejects uncommitted inputs, missing routes, duplicate rows, and unknown comparison categories. It imports only public product sources and frontend tooling.

## What each route records

| Field | Source and interpretation |
| --- | --- |
| `id`, `path`, `kind` | Stable `web:<route path>` key, router path without the hosted base prefix, and screen, redirect, or fallback. The router order is retained. |
| `source`, `declaration`, `guards` | Routed component, lazy Angular import or eager binding, declaration line, redirect target, ancestor shell and guards. The bootstrap entry point is recorded once at the inventory level. |
| `access`, `stateOwners`, `apiDeclarations` | Recorded navigator access, named component/facade/store sources, existing integration labels, and direct endpoint fragments found in their source files. Missing declarations remain unknown. These fields describe code associations and do not establish API execution or server authorization. |
| `target`, `migrationStatus` | Existing public workstream issue owners and one sanitized historical comparison category per route. Every route starts as baseline evidence. |
| `directTemplate`, `viewportVerification` | User event handlers and source lines, recognized direct adapter or wrapper selectors, and local media/container rules. Child component actions, nested adapter paths, and viewport behavior require separate verification. |
| `tests` | Paths to nearby component tests and UI/functional specs with exact literal route references. Parameterized paths and indirect coverage may require manual association. Entries remain unqualified until an exact candidate run establishes coverage. |

## Baseline coverage and follow-up

The source verifier accounts for 69 entries: 66 screens, two redirects, and the wildcard fallback. The shell is a protected ancestor rather than an additional screen. The declarations contain 64 lazy component bindings and three eager bindings including the fallback. Four routes explicitly declare an unsaved-change guard.

The export links 61 routes to direct template actions, 53 to direct endpoint declarations, 57 to test sources, 49 to local viewport rules, and 12 to recognized adapter or wrapper selectors. These counts describe the product sources used for discovery. The [baseline verification record](angular-web-modernization-baseline.md#exact-source-verification-captured) identifies separate exact-source CI evidence and its coverage limits.

The screen comparison has 34 partial associations and 32 screens with no identified matching reference story or image. The two redirects and fallback are routed behavior and have no visual equivalent to qualify. An exact comparison would require proof of action, authorization, and viewport parity. Example identifiers, reference revisions, and the detailed comparison remain restricted.

Records that share a component remain separate routes. For example, global and Workspace-scoped Files and the four report reader paths have different path or context contracts. Project detail can render multiple views under one parameterized route. Its direct adapter markers do not establish which view or permissions are active. Resolve projected views, negative capabilities and duplicate user-facing behavior with the responsible workstream.

See [#3733](https://github.com/Coglatate/Coglatas/issues/3733) for shared interaction contracts, [#3735](https://github.com/Coglatate/Coglatas/issues/3735) through [#3738](https://github.com/Coglatate/Coglatas/issues/3738) for adapter and vendor removal, and [#3755](https://github.com/Coglatate/Coglatas/issues/3755) and [#3756](https://github.com/Coglatate/Coglatas/issues/3756) for runtime acceptance. Retain server authority throughout. This inventory changes no runtime behavior and needs no product rollback.
