import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectSyncfusionBundles } from './check-syncfusion-bundle.mjs';

const index = '<script src="/api/runtime-config.js"></script><script src="main.js"></script>';
const gantt = ['gantt.js', 'ejs-gantt ejs-grid @syncfusion/ej2-grids'];

test('accepts lazy Gantt with its embedded Grid', () => {
  assert.deepEqual(inspectSyncfusionBundles(index, new Map([['main.js', 'application shell'], gantt])),
    { initialCount: 1, ganttChunk: 'gantt.js', bundleCount: 2 });
});

test('rejects Syncfusion in an initial JavaScript chunk', () => {
  assert.throws(() => inspectSyncfusionBundles(index, new Map([['main.js', '@syncfusion/ej2-gantt'], gantt])),
    /Syncfusion code entered the initial bundle: main\.js/u);
});

test('rejects the retired standalone Grid adapter in a lazy chunk', () => {
  for (const marker of ['app-syncfusion-data-grid', 'coglatas-syncfusion-grid']) {
    const bundles = new Map([['main.js', 'application shell'], gantt, ['retired.js', marker]]);
    assert.throws(() => inspectSyncfusionBundles(index, bundles), /Retired standalone Syncfusion Grid code/u);
  }
});

test('rejects missing initial or lazy Gantt chunks', () => {
  assert.throws(() => inspectSyncfusionBundles(index, new Map([gantt])), /could not read the initial JavaScript chunk/u);
  assert.throws(() => inspectSyncfusionBundles(index, new Map([['main.js', 'application shell']])), /could not identify the lazy Syncfusion Gantt chunk/u);
});
