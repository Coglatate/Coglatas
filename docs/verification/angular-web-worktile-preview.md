# Worktile Schedule visual candidate

The preview is a separate Angular build configuration. The ordinary app still uses the current lazy Schedule renderer. The new visual component consumes `CoglatasGanttContract` and keeps Worktile types inside the adapter. The resize preview captures typed edit intents without performing requests or persisting data. The included native companion uses the existing Schedule component in read-only narrow presentation with synthetic data. [#3724](https://github.com/Coglatate/Coglatas/issues/3724) [#3737](https://github.com/Coglatate/Coglatas/issues/3737)

The chart keeps the authorized hierarchy, valid scheduled date ranges, dated milestones, progress, and Finish-to-Start dependency display. Partial, unscheduled, and out-of-window rows stay visible in the table without a fabricated bar. Set an explicit civil-date window of up to 90 inclusive days and choose English or Japanese. The adapter keeps vendor table reordering, linking, automatic extension, and print controls disabled. The right-end resize is the only qualified pointer proposal in this preview. Production-authoritative forms and reconciliation remain with the existing Project Schedule.

The preview dev dependencies are the audited `@worktile/gantt@22.0.0`, `date-fns@4.4.0`, `@date-fns/tz@1.5.0`, and `html2canvas@1.4.1`, with the existing Angular and CDK versions. The Worktile npm archive omits its MIT license file. The exact source notice at the registry's git head `f00ce1837c681215583e3362fdbfdb9c425fb84b` is retained and copied into the preview output. [Upstream notice](https://github.com/worktile/ngx-gantt/blob/f00ce1837c681215583e3362fdbfdb9c425fb84b/LICENSE) [Packaged preview notice](../../frontend/src/third-party/worktile-gantt.MIT.txt)

From `frontend`, build the preview with the existing production compiler settings and unchanged budgets. Serve `dist/worktile-preview` from the root of an isolated static HTTP origin and open `/worktile-preview.html`.

```powershell
npm ci --ignore-scripts
npm exec -- ng build --configuration production,worktile-preview
npm test -- --include='**/worktile-gantt-projection.spec.ts'
```

The chart-only production-mode preview measured 495.02 kB initial raw size and 116.33 kB estimated transfer under the existing initial budgets. It emitted a 201.15 kB lazy `html2canvas` chunk and reported the module's CommonJS optimization warning.

The chart-only baseline at `93d2777d3f852a3c4034fa143fe5e3e86299cad0` passed four projection tests, including the 500-item/2,000-dependency bound and overflow checks. Chromium `156.0.8078.4` rendered the March 2031 marker and Finish-to-Start line in UTC, Asia/Tokyo, and America/Los_Angeles at the same marker offset. The smoke verified the English-to-Japanese and March-to-April changes, undated row labels without bars, the native companion, and the bundled MIT notice. The preview did not request either the print chunk or the old visual renderer chunk.

## Right-end resize qualification

Only authorized, fully visible leaf tasks with complete dates get taskbar drag handles. The adapter recognizes the pinned vendor's right handle, captures the task's current ID, dates, and version, and rechecks scope, dates, and permissions before it emits a single schedule intent. Escape, pointer cancellation, a changed chart input or teardown forgets the gesture and discards vendor changes. Left-end and whole-bar drags emit no intent. The preview records proposals and restores the chart from the unchanged fixture.

The focused Angular suite passed 74 tests across the projection, resize, and Project Detail facade specs. The new facade case uses the maintained schedule fixture, real facade, and Angular's mocked HTTP transport. It verifies zero PATCH requests after cancellation and one versioned schedule PATCH plus canonical GET after completion. This is separate from real PostgreSQL and browser interaction evidence.

The resize preview built at 499.93 kB initial raw size and 117.67 kB estimated transfer under the existing budget settings. Chromium `156.0.8078.4` physically completed a right resize and then exercised Escape before pointer release and a left-handle drag. In UTC, Asia/Tokyo, and America/Los_Angeles the completed gesture emitted one proposal ending March 18, 2031 with expected version 1. The subsequent gestures emitted none and the standalone preview sent no PATCH.

```powershell
npm test -- --include='**/worktile-gantt-projection.spec.ts' `
  --include='**/worktile-gantt-resize.spec.ts' --include='**/project-detail.facade.spec.ts'
```

For the next full-stack run, reuse the existing `TASK-V1-PR06` fixture and manager session. Mount the candidate through a test-only chart host wired to `ProjectDetailFacade.applyGanttEdit` and `setScheduleInteractionActive`. Use the same writable leaf Task and authoritative schedule read for a physical right-handle gesture. Check one PATCH and one canonical refetch on release, then repeat with Escape followed by release and check zero PATCH requests and unchanged dates and version. The current standalone preview has no full-stack host wiring.

Product adoption still needs real PostgreSQL-backed allowed, denied and stale edits, a decision on pointer progress and milestone gestures, bounded matched performance, scoped theme and keyboard accessibility review, and a reviewed dependency and bundle disposition. The preview is a chart-only qualification slice and introduces no production rollback requirement.
