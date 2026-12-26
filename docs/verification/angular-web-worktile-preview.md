# Worktile Schedule visual candidate

The preview is a separate Angular build configuration. The ordinary app still uses the current lazy Schedule renderer. The new visual component consumes `CoglatasGanttContract` and keeps Worktile types inside the adapter. There is no new application route, feature flag, API call, edit emitter, or server behavior. The included native companion uses the existing Schedule component in read-only narrow presentation with synthetic data. [#3724](https://github.com/Coglatate/Coglatas/issues/3724) [#3737](https://github.com/Coglatate/Coglatas/issues/3737)

The chart keeps the authorized hierarchy, valid scheduled date ranges, dated milestones, progress, and Finish-to-Start dependency display. Partial, unscheduled, and out-of-window rows stay visible in the table without a fabricated bar. Set an explicit civil-date window of up to 90 inclusive days and choose English or Japanese. The adapter disables vendor edits, row dragging, linking, automatic extension and print controls. Production-authoritative forms and reconciliation remain with the existing Project Schedule.

The preview dev dependencies are the audited `@worktile/gantt@22.0.0`, `date-fns@4.4.0`, `@date-fns/tz@1.5.0`, and `html2canvas@1.4.1`, with the existing Angular and CDK versions. The Worktile npm archive omits its MIT license file. The exact source notice at the registry's git head `f00ce1837c681215583e3362fdbfdb9c425fb84b` is retained and copied into the preview output. [Upstream notice](https://github.com/worktile/ngx-gantt/blob/f00ce1837c681215583e3362fdbfdb9c425fb84b/LICENSE) [Packaged preview notice](../../frontend/src/third-party/worktile-gantt.MIT.txt)

From `frontend`, build the preview with the existing production compiler settings and unchanged budgets. Serve `dist/worktile-preview` from the root of an isolated static HTTP origin and open `/worktile-preview.html`.

```powershell
npm ci --ignore-scripts
npm exec -- ng build --configuration production,worktile-preview
npm test -- --include='**/worktile-gantt-projection.spec.ts'
```

The production-mode preview build measured 495.02 kB initial raw size and 116.33 kB estimated transfer under the existing initial budgets. It emitted a 201.15 kB lazy `html2canvas` chunk and reported the module's CommonJS optimization warning. The compiler and bundle budget settings remain the standard production settings.

Four projection tests passed, including the 500-item/2,000-dependency bound and overflow checks. Chromium `156.0.8078.4` rendered the March 2031 marker and Finish-to-Start line in UTC, Asia/Tokyo, and America/Los_Angeles at the same marker offset. The smoke verified the English-to-Japanese and March-to-April changes, undated row labels without bars, the native companion, and the bundled MIT notice. The preview did not request either the print chunk or the old visual renderer chunk.

Product adoption still needs real PostgreSQL-backed allowed, denied and stale edits, a decision on pointer progress and milestone gestures, bounded matched performance, scoped theme and keyboard accessibility review, and a reviewed dependency and bundle disposition. The preview is a chart-only qualification slice and introduces no production rollback requirement.
