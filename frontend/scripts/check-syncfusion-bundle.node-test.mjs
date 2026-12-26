import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectSyncfusionBundles } from './check-syncfusion-bundle.mjs';

const index = '<script src="/api/runtime-config.js"></script><script src="main.js"></script>';
const initial = ['main.js', 'application shell'];
const syncfusion = ['syncfusion.js', 'ejs-gantt ejs-grid @syncfusion/ej2-grids'];
const dhtmlx = ['dhtmlx.js', 'dhtmlx-schedule-renderer gantt_task_line'];

test('accepts the ordinary lazy DHTMLX and separate lazy Syncfusion Gantt control with its embedded Grid', () => {
  assert.deepEqual(inspectSyncfusionBundles(index, new Map([initial, dhtmlx]), { hasChartStylesheet: true }),
    { initialCount: 1, ganttChunk: 'dhtmlx.js', bundleCount: 2 });
  assert.deepEqual(inspectSyncfusionBundles(index, new Map([initial, syncfusion]), { control: true }),
    { initialCount: 1, ganttChunk: 'syncfusion.js', bundleCount: 2 });
});

test('rejects either vendor chart in an initial JavaScript chunk', () => {
  assert.throws(() => inspectSyncfusionBundles(index, new Map([['main.js', syncfusion[1]], dhtmlx])),
    /Syncfusion code entered the initial bundle: main\.js/u);
  assert.throws(() => inspectSyncfusionBundles(index, new Map([['main.js', dhtmlx[1]]]), { control: true }),
    /DHTMLX code entered the initial bundle: main\.js/u);
});

test('rejects the retired standalone Grid adapter in either build mode', () => {
  for (const marker of ['app-syncfusion-data-grid', 'coglatas-syncfusion-grid']) {
    const retired = ['retired.js', marker];
    assert.throws(() => inspectSyncfusionBundles(index, new Map([initial, dhtmlx, retired])),
      /Retired standalone Syncfusion Grid code/u);
    assert.throws(() => inspectSyncfusionBundles(index, new Map([initial, syncfusion, retired]), { control: true }),
      /Retired standalone Syncfusion Grid code/u);
  }
});

test('rejects missing or wrong renderer chunks and chart CSS in either initial index or Syncfusion control output', () => {
  assert.throws(() => inspectSyncfusionBundles(index, new Map([dhtmlx])), /could not read the initial JavaScript chunk/u);
  assert.throws(() => inspectSyncfusionBundles(index, new Map([initial])), /must contain only the lazy DHTMLX/u);
  assert.throws(() => inspectSyncfusionBundles(index, new Map([initial, dhtmlx, syncfusion])),
    /must contain only the lazy DHTMLX/u);
  assert.throws(() => inspectSyncfusionBundles(index, new Map([initial, dhtmlx]), { control: true }),
    /must contain only the lazy Syncfusion/u);
  assert.throws(() => inspectSyncfusionBundles(index, new Map([initial, syncfusion]), { control: true, hasChartStylesheet: true }),
    /must contain only the lazy Syncfusion/u);
  assert.throws(() => inspectSyncfusionBundles(index + '<link href="dhtmlx-chart.css">', new Map([initial, dhtmlx])),
    /DHTMLX chart CSS is present in the initial index/u);
});
