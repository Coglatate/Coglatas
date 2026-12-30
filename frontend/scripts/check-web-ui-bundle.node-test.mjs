import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyWebUiBundle } from './check-web-ui-bundle.mjs';

async function withBundle(action) {
  const output = await mkdtemp(join(tmpdir(), 'coglatas-web-bundle-'));
  try {
    await mkdir(join(output, 'licenses'));
    await writeFile(join(output, 'index.html'), '<script src="/api/ui/runtime-config.js"></script><script src="main.js"></script>');
    await writeFile(join(output, 'main.js'), 'const shell = "Coglatas";');
    await writeFile(join(output, 'chart.js'), 'const chart = "dhtmlx-schedule-renderer gantt_task_line";');
    await writeFile(join(output, 'dhtmlx-chart.css'), '.gantt_task_line{font-family:var(--coglatas-font-family)}');
    await copyFile(new URL('../src/third-party/dhtmlx-gantt.MIT.txt', import.meta.url), join(output, 'licenses/dhtmlx-gantt.MIT.txt'));
    await action(output);
  } finally {
    await rm(output, { recursive: true });
  }
}

test('accepts a lazy chart and the verified MIT notice', async () => {
  await withBundle(async (output) => {
    assert.deepEqual(await verifyWebUiBundle(output), { initialScripts: 1, checkedFiles: 5, lazyChart: 'chart.js' });
  });
});

test('accepts Storybook identifiers derived from a workspace name', async () => {
  await withBundle(async (output) => {
    await writeFile(join(output, 'webpack.js'), 'var C_repo_Coglatas_syncfusion_terminal_frontend_module = {};');
    assert.equal((await verifyWebUiBundle(output, { storybook: true })).checkedFiles, 6);
  });
});

test('rejects a retired vendor directory even without a stylesheet', async () => {
  await withBundle(async (output) => {
    await mkdir(join(output, 'assets/vendor/syncfusion'), { recursive: true });
    await assert.rejects(verifyWebUiBundle(output), /Retired UI vendor directory/u);
  });
});

test('rejects retired vendor markers in lazy JavaScript and source maps', async () => {
  for (const [path, contents] of [['legacy.js', 'const tag = "ejs-gantt";'], ['legacy.js.map', '{"sources":["@syncfusion/ej2-base"]}']]) {
    await withBundle(async (output) => {
      await writeFile(join(output, path), contents);
      await assert.rejects(verifyWebUiBundle(output), /Retired UI vendor marker/u);
    });
  }
});

test('checks Storybook for retired vendor markers without requiring the application entry point', async () => {
  await withBundle(async (output) => {
    await writeFile(join(output, 'index.html'), '<iframe src="iframe.html"></iframe>');
    assert.equal((await verifyWebUiBundle(output, { storybook: true })).checkedFiles, 5);
    await writeFile(join(output, 'iframe.html'), '<ejs-gantt></ejs-gantt>');
    await assert.rejects(verifyWebUiBundle(output, { storybook: true }), /Retired UI vendor marker/u);
  });
});

test('rejects eager DHTMLX code or non-local chart resources', async () => {
  await withBundle(async (output) => {
    await writeFile(join(output, 'main.js'), 'const chart = "dhtmlx-schedule-renderer";');
    await assert.rejects(verifyWebUiBundle(output), /initial bundle/u);
  });
  await withBundle(async (output) => {
    await writeFile(join(output, 'dhtmlx-chart.css'), '.gantt_task_line{font-family:var(--coglatas-font-family);background:url(remote.woff)}');
    await assert.rejects(verifyWebUiBundle(output), /no external or embedded resources/u);
  });
});
