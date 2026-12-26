# Angular Web visual and interaction evidence matrix

This preparation for [#3730](https://github.com/Coglatate/Coglatas/issues/3730) maps a small set of existing production-source Playwright cases to the Web modernization prerequisites. It also records the Storybook source states to review against the approved design. The manifest uses the checked-in synthetic fixtures and does not change product behavior, screenshot baselines, CI routing, or required checks.

The [machine-readable matrix](../../scripts/ci/web-ui-visual-matrix.json) identifies tests by path, exact title, and project. It separates these evidence types.

| Evidence | Existing coverage |
| --- | --- |
| Linux pixel assertions | Workspace shell at 1280×900 and mobile drawer at 390×844 against the existing approved PNGs. The matrix records the unchanged baseline hashes. |
| Layout and captures | Japanese public product fixtures across supported workflows at 390×844, 768×1024, and a 1536×1024 desktop control, in both themes. The original tests assert containment and attach screenshots for inspection. They do not compare those images to a reference. |
| Interaction assertions | Japanese and English account preference and navigation, preserved user-supplied text and drafts, keyboard Workspace selection, explicit route scope, stale preference removal, and a synthetic composition Escape focus case. |
| Storybook source references | Shell, mobile drawer, tablet, focus, loading, empty, other-scope members, and permission-denied stories. Existing pipeline build evidence and this source inventory cannot establish a successful visual comparison. |

Use the current repository-pinned Playwright dependencies and a clean checkout at the revision under evaluation. The preparation commands below do not launch a browser or rebuild frontend assets. `discover` resolves every mapped case, validates the Storybook source references, and hashes the two Linux baselines. The summary consumes the already emitted `observation.json` from the existing full static Angular Playwright job. Supply the exact hosted run ID, run attempt, and job key. It verifies source SHA, frontend build SHA, run identity, and the full discovery roster before joining the selected rows. It rejects zero or ambiguous discovery, missing execution, skips, expected failures, and retry-only passes. A failed full-suite observation keeps the summary unsuccessful even when all mapped cases passed.

```bash
node --test scripts/ci/check-web-ui-visual-matrix.node-test.mjs
node scripts/ci/check-web-ui-visual-matrix.mjs discover
node scripts/ci/check-web-ui-visual-matrix.mjs summarize /local/observation.json "$RUN_ID" "$RUN_ATTEMPT" "$JOB_KEY" /local/visual-matrix-result.json
```

Use the existing Linux verification path in [the test guide](../TESTING.md) for actual screenshot baseline comparison. The summary neither starts a second test run nor verifies the observation producer independently. A successful summary is static evidence for the listed cases. Keep sources, captures, and reviewer access to the approved modernization reference in the restricted evidence repository. Do not include private screenshots, test payloads, or URLs in this manifest.

The exact 1440 px design target, real zoom and touch interaction, reduced motion, forced colors, native IME, and modernized Storybook token states still require candidate execution. The existing 1536 px control and the synthetic composition test are narrower observations. Compare reference screenshots and confirm appropriate per-surface tolerances before adding or refreshing any snapshots. Record applicable Firefox, WebKit, localization, accessibility, and backend authority results from their owning lanes. [Compatibility-critical suite](../ci/compat-critical-suite.md) · [Angular Web baseline](angular-web-modernization-baseline.md)
