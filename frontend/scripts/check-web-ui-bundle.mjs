import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Webpack can embed absolute workspace paths in Storybook module identifiers.
const retiredVendor = /@syncfusion(?:[\/\\]|%2f)|(?:^|[\/\\])syncfusion(?:[\/\\]|$)|\bsyncfusion[-_]license\b|\bSyncfusion\s+Essential\b|\bej2-[\w-]+|\bejs-(?:grid|gantt)\b/iu;
const inspectable = /\.(?:[cm]?js|css|html|map|txt|json)$/iu;
const chartStylesheet = 'dhtmlx-chart.css';
const dhtmlxMarker = 'dhtmlx-schedule-renderer';
const noticeHash = 'acdb45fbc7d5335697a2d328bdab0b6285ea398e1532720a5b7be897ec70628f';

async function* files(root, relativeDirectory = '') {
  const entries = await readdir(join(root, relativeDirectory), { withFileTypes: true });
  for (const entry of entries) {
    const relativePath = join(relativeDirectory, entry.name);
    if (entry.isDirectory()) {
      if (retiredVendor.test(relativePath)) { throw new Error(`Retired UI vendor directory: ${relativePath}`); }
      yield* files(root, relativePath);
    } else {
      yield relativePath;
    }
  }
}

export async function verifyWebUiBundle(outputRoot, { storybook = false } = {}) {
  const initialScripts = storybook ? new Set() : await verifyInitialScripts(outputRoot);
  let lazyChart;
  let checkedFiles = 0;
  for await (const path of files(outputRoot)) {
    checkedFiles += 1;
    if (retiredVendor.test(path)) { throw new Error(`Retired UI vendor asset: ${path}`); }
    if (!inspectable.test(path)) { continue; }
    const contents = await readFile(join(outputRoot, path), 'utf8');
    if (retiredVendor.test(contents)) { throw new Error(`Retired UI vendor marker: ${path}`); }
    if (path.endsWith('.js') && !initialScripts.has(path) && contents.includes(dhtmlxMarker) && contents.includes('gantt_task_line')) {
      lazyChart = path;
    }
  }
  if (!storybook && !lazyChart) { throw new Error('Bundle analysis could not identify the lazy DHTMLX renderer.'); }

  const css = await readFile(join(outputRoot, chartStylesheet), 'utf8');
  if (/@import\b|@font-face\b|url\s*\(|[\uE000-\uF8FF]|dhx-gantt-icons/iu.test(css) || !css.includes('--coglatas-font-family')) {
    throw new Error('DHTMLX chart CSS must use product fonts and no external or embedded resources.');
  }
  const notice = await readFile(join(outputRoot, 'licenses/dhtmlx-gantt.MIT.txt'));
  if (createHash('sha256').update(notice).digest('hex') !== noticeHash) {
    throw new Error('The emitted DHTMLX MIT notice differs from the verified package notice.');
  }
  return { initialScripts: initialScripts.size, checkedFiles, lazyChart };
}

async function verifyInitialScripts(outputRoot) {
  const index = await readFile(join(outputRoot, 'index.html'), 'utf8');
  if (index.includes(chartStylesheet)) { throw new Error('DHTMLX chart CSS is present in the initial index.'); }

  // The runtime configuration endpoint is served by ASP.NET Core.
  const initialScripts = new Set([...index.matchAll(/src="([^"?]+\.js)"/gu)]
    .map((match) => match[1])
    .filter((script) => !script.startsWith('/api/')));
  if (initialScripts.size === 0) { throw new Error('Bundle analysis could not identify initial JavaScript chunks.'); }

  for (const script of initialScripts) {
    const contents = await readFile(join(outputRoot, script), 'utf8');
    if (contents.includes(dhtmlxMarker) || contents.includes('gantt_task_line')) {
      throw new Error(`DHTMLX code entered the initial bundle: ${script}`);
    }
  }

  return initialScripts;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const storybook = process.argv[2] === '--storybook';
  if (process.argv.length !== (storybook ? 3 : 2)) { throw new Error('Expected the production build or --storybook.'); }
  const outputDirectory = storybook ? '../storybook-static/' : '../dist/coglatas-web/';
  const result = await verifyWebUiBundle(fileURLToPath(new URL(outputDirectory, import.meta.url)), { storybook });
  console.log(storybook ? `Verified ${result.checkedFiles} Storybook files.` :
    `Verified ${result.initialScripts} initial chunks and ${result.checkedFiles} output files. Lazy DHTMLX renderer: ${result.lazyChart}.`);
}
