import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const chartStylesheet = 'dhtmlx-chart.css';
const dhtmlxMarker = 'dhtmlx-schedule-renderer';

export function inspectSyncfusionBundles(index, bundles, { control = false, hasChartStylesheet = false } = {}) {
  if (index.includes(chartStylesheet)) {
    throw new Error('DHTMLX chart CSS is present in the initial index.');
  }
  // Runtime configuration is an API endpoint rather than a generated script.
  const initialScripts = [...index.matchAll(/src="([^"?]+\.js)"/gu)]
    .map((match) => match[1])
    .filter((script) => !script.startsWith('/api/'))
    .map((script) => script.replace(/^\.?\//u, ''));

  if (initialScripts.length === 0) {
    throw new Error('Bundle analysis could not identify initial JavaScript chunks.');
  }
  for (const script of initialScripts) {
    const contents = bundles.get(script);
    if (contents === undefined) {
      throw new Error(`Bundle analysis could not read the initial JavaScript chunk: ${script}`);
    }
    if (contents.includes('@syncfusion/') || contents.includes('ej2-') || contents.includes('ejs-gantt')) {
      throw new Error(`Syncfusion code entered the initial bundle: ${script}`);
    }
    if (contents.includes(dhtmlxMarker) || contents.includes('gantt_task_line')) {
      throw new Error(`DHTMLX code entered the initial bundle: ${script}`);
    }
  }

  let dhtmlxGanttChunk;
  let syncfusionGanttChunk;
  for (const [file, contents] of bundles) {
    // Gantt can legitimately ship its embedded Grid. These are markers for the retired standalone adapter.
    if (contents.includes('app-syncfusion-data-grid') || contents.includes('coglatas-syncfusion-grid')) {
      throw new Error(`Retired standalone Syncfusion Grid code entered the bundle: ${file}`);
    }
    if (initialScripts.includes(file)) {continue;}
    if (contents.includes('ejs-gantt')) {syncfusionGanttChunk ??= file;}
    if (contents.includes(dhtmlxMarker) && contents.includes('gantt_task_line')) {dhtmlxGanttChunk ??= file;}
  }
  if (control && (!syncfusionGanttChunk || dhtmlxGanttChunk || hasChartStylesheet)) {
    throw new Error('The isolated comparison must contain only the lazy Syncfusion Gantt renderer.');
  }
  if (!control && (!dhtmlxGanttChunk || syncfusionGanttChunk)) {
    throw new Error('The ordinary build must contain only the lazy DHTMLX Gantt renderer.');
  }
  const ganttChunk = control ? syncfusionGanttChunk : dhtmlxGanttChunk;
  return { initialCount: initialScripts.length, ganttChunk, bundleCount: bundles.size };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const control = process.argv[2] === '--syncfusion-gantt-control';
  if (process.argv.length !== (control ? 3 : 2)) {
    throw new Error('Expected either the ordinary build or --syncfusion-gantt-control.');
  }
  const directory = control ? 'syncfusion-gantt-control' : 'coglatas-web';
  const outputRoot = fileURLToPath(new URL(`../dist/${directory}/`, import.meta.url));
  const index = await readFile(join(outputRoot, 'index.html'), 'utf8');
  const files = await readdir(outputRoot);
  const jsFiles = files.filter((file) => file.endsWith('.js'));
  const bundles = new Map(await Promise.all(jsFiles.map(async (file) =>
    [file, await readFile(join(outputRoot, file), 'utf8')])));
  const { initialCount, ganttChunk, bundleCount } = inspectSyncfusionBundles(index, bundles,
    { control, hasChartStylesheet: files.includes(chartStylesheet) });
  if (!control) {
    const css = await readFile(join(outputRoot, chartStylesheet), 'utf8');
    if (/@import\b|@font-face\b|url\s*\(|[\uE000-\uF8FF]|dhx-gantt-icons/iu.test(css) ||
      !css.includes('--coglatas-font-family')) {
      throw new Error('DHTMLX chart CSS must use product fonts and no external or embedded resources.');
    }
    const notice = await readFile(join(outputRoot, 'licenses/dhtmlx-gantt.MIT.txt'));
    const noticeHash = createHash('sha256').update(notice).digest('hex');
    if (noticeHash !== 'acdb45fbc7d5335697a2d328bdab0b6285ea398e1532720a5b7be897ec70628f') {
      throw new Error('The emitted DHTMLX MIT notice differs from the verified package notice.');
    }
  }
  console.log(`Verified ${initialCount} initial chunks and lazy Gantt chunk ${ganttChunk}; ${bundleCount} JavaScript bundles inspected for the retired Grid adapter.`);
}
