import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const control = process.argv[2] === '--syncfusion-gantt-control';
if (process.argv.length !== (control ? 3 : 2)) {
  throw new Error('Expected either the ordinary build or --syncfusion-gantt-control.');
}
const directory = control ? 'syncfusion-gantt-control' : 'coglatas-web';
const outputRoot = fileURLToPath(new URL(`../dist/${directory}/`, import.meta.url));
const index = await readFile(join(outputRoot, 'index.html'), 'utf8');
const chartStylesheet = 'dhtmlx-chart.css';
const dhtmlxMarker = 'dhtmlx-schedule-renderer';
if (index.includes(chartStylesheet)) {
  throw new Error('DHTMLX chart CSS is present in the initial index.');
}
// Same-origin runtime configuration is an HTTP endpoint, not a generated
// bundle file. Keep it out of filesystem inspection while retaining every
// Angular script emitted into index.html.
const initialScripts = [...index.matchAll(/src="([^"?]+\.js)"/gu)]
  .map((match) => match[1])
  .filter((script) => !script.startsWith('/api/'));

if (initialScripts.length === 0) {
  throw new Error('Bundle analysis could not identify initial JavaScript chunks.');
}

for (const script of initialScripts) {
  const contents = await readFile(join(outputRoot, script), 'utf8');
  if (contents.includes('@syncfusion/') || contents.includes('ej2-')) {
    throw new Error(`Syncfusion code entered the initial bundle: ${script}`);
  }
  if (contents.includes(dhtmlxMarker) || contents.includes('gantt_task_line')) {
    throw new Error(`DHTMLX code entered the initial bundle: ${script}`);
  }
}

const bundleFiles = await readdir(outputRoot);
const lazyScripts = bundleFiles.filter((file) => file.endsWith('.js') && !initialScripts.includes(file));
let gridChunk;
let syncfusionGanttChunk;
let dhtmlxGanttChunk;
for (const file of lazyScripts) {
  const contents = await readFile(join(outputRoot, file), 'utf8');
  if (contents.includes('ejs-grid')) {gridChunk = file;}
  if (contents.includes('ejs-gantt')) {syncfusionGanttChunk = file;}
  if (contents.includes(dhtmlxMarker) && contents.includes('gantt_task_line')) {dhtmlxGanttChunk = file;}
}
if (!gridChunk) {
  throw new Error('Bundle analysis could not identify the lazy Syncfusion grid chunk.');
}

if (control) {
  if (!syncfusionGanttChunk || dhtmlxGanttChunk || bundleFiles.includes(chartStylesheet)) {
    throw new Error('The isolated comparison must contain only the lazy Syncfusion Gantt renderer.');
  }
} else {
  if (!dhtmlxGanttChunk || syncfusionGanttChunk) {
    throw new Error('The ordinary build must contain only the lazy DHTMLX Gantt renderer.');
  }
  const css = await readFile(join(outputRoot, chartStylesheet), 'utf8');
  if (/@import\b|@font-face\b|url\s*\(|[\uE000-\uF8FF]|dhx-gantt-icons/iu.test(css) ||
    !css.includes('--coglatas-font-family')) {
    throw new Error('DHTMLX chart CSS must use product fonts and no external or embedded resources.');
  }
  const notice = await readFile(join(outputRoot, 'licenses/dhtmlx-gantt.MIT.txt'));
  const noticeHash = createHash('sha256').update(notice).digest('hex');
  if (noticeHash !== '2227d175570548d6b0ea3c286878dd11225b0eaec6f6eb5e125f6b0465fdb717') {
    throw new Error('The emitted DHTMLX MIT notice differs from the verified package notice.');
  }
}

const ganttChunk = control ? syncfusionGanttChunk : dhtmlxGanttChunk;
console.log(`Verified ${initialScripts.length} initial chunks, lazy Syncfusion Grid chunk ${gridChunk}, and lazy Gantt chunk ${ganttChunk}.`);
