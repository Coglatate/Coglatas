# QSEC-MIG-04 — bounded frontend lint remediation, batch 2

## Exact prior results

- Candidate `66747f254b2b489e3ffabc5ad4b753cb10754995`: [Frontend Static Analysis](https://github.com/Coglatate/Coglatas/actions/runs/48472955858), ESLint 82,732, Stylelint 3,431, 152 over-ceiling rules (146 ESLint + 6 Stylelint), zero fatal errors. Compared to `ea507fd6`: -8 ESLint, -14 Stylelint, -7 over-ceiling rules. Absolute lint remains failing.
- [Artifact 16367620244](https://github.com/Coglatate/Coglatas/actions/runs/48472955858/artifacts/16367620244), 2,252,570 bytes, archive SHA-256 `4e9365f141d4799eb5bce3ba69771538f9669f7f0f21d7feb0e35ed3c07c3350`, independently matched to downloaded bytes. Native summary and per-rule counts, not SARIF multiplicity, establish the denominator.
- [Angular product job](https://github.com/Coglatate/Coglatas/actions/runs/48472955848/job/148901476892) passed the production build and all 176 test files / 2,361 tests. [CI-tooling regression job](https://github.com/Coglatate/Coglatas/actions/runs/48472955848/job/148901476742) passed all 13 suites / 295 tests, without a coverage target. Publication, SDK qualification, candidate SAST metadata, repeated-line, Actions static analysis and LegacyNameGuard succeeded. The exact historical Main lint control still failed.

## Current bounded change

The latest native Stylelint inventory reports 589 `declaration-block-single-line-max-declarations` findings vs the retained ceiling of 317. Expand only 347 eligible original single-line declaration blocks at actual reported positions across ten active product CSS/SCSS files. Preserve selectors, every declaration value, order and punctuation. Only whitespace changes are permitted; each converted declaration sequence must reconstruct the original source exactly, and the non-whitespace character sequence of each file must match. Quoted/escaped or commented bodies, nested/ambiguous blocks and unmatched lines are left untouched. Add empty lines at the reported rule/at-rule locations and between adjacent expanded rules where applicable. No selector renames, media-query behavior changes, new suppression, test changes, or baseline/config/lock changes.

- `frontend/src/app/features/files/files-page/files-page.component.scss`: 54 blocks expanded; 0 distinct targeted lines left unchanged; 58 blank lines inserted.
- `frontend/src/app/features/projects/project-detail-page/project-detail-page.component.scss`: 43 blocks expanded; 1 distinct targeted lines left unchanged; 42 blank lines inserted.
- `frontend/src/app/features/projects/task-detail-page/task-detail-page.component.scss`: 43 blocks expanded; 0 distinct targeted lines left unchanged; 41 blank lines inserted.
- `frontend/src/app/features/projects/my-tasks-page/my-tasks-page.component.scss`: 36 blocks expanded; 1 distinct targeted lines left unchanged; 36 blank lines inserted.
- `frontend/src/app/features/home/home-page.component.scss`: 25 blocks expanded; 2 distinct targeted lines left unchanged; 26 blank lines inserted.
- `frontend/src/app/features/files/file-browser-sidebar/file-browser-sidebar.component.scss`: 31 blocks expanded; 0 distinct targeted lines left unchanged; 31 blank lines inserted.
- `frontend/src/app/features/projects/task-execution-scope/task-execution-scope.component.scss`: 31 blocks expanded; 0 distinct targeted lines left unchanged; 31 blank lines inserted.
- `frontend/src/styles.scss`: 30 blocks expanded; 0 distinct targeted lines left unchanged; 30 blank lines inserted.
- `frontend/src/app/features/messaging/workspace-channels/workspace-channels-page.component.scss`: 29 blocks expanded; 0 distinct targeted lines left unchanged; 30 blank lines inserted.
- `frontend/src/app/features/aq/aq-page.css`: 25 blocks expanded; 0 distinct targeted lines left unchanged; 28 blank lines inserted.

Actual finding counts and full Angular unit/build qualification are pending. Do not infer a pass from the number of expanded blocks or from the preceding candidate's tests.

## Main drift

Current observed Main is `d75afbf2d070f68ee26e2df5a0e5feeadcc6ecfb` (two later dependency updates: Node image digest and Hono override). This batch deliberately retains the existing exact historical control and dependency tree to isolate the lint-only change. Reconcile Main separately, review lockfile consistency and repeat qualification on the reconciled candidate before merge. Main is not modified and release remains NO_GO.
