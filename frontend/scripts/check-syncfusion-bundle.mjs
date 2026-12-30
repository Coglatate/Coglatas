import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outputRoot = fileURLToPath(new URL('../dist/coglatas-web/', import.meta.url));
const index = await readFile(join(outputRoot, 'index.html'), 'utf8');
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
}

const bundleFiles = (await readdir(outputRoot)).filter((file) => file.endsWith('.js'));
let ganttChunk;
for (const file of bundleFiles) {
  const contents = await readFile(join(outputRoot, file), 'utf8');
  if (contents.includes('app-syncfusion-data-grid') || contents.includes('coglatas-syncfusion-grid')) {
    throw new Error(`Retired standalone Syncfusion Grid code entered the bundle: ${file}`);
  }
  if (!initialScripts.includes(file) && contents.includes('ejs-gantt')) {
    ganttChunk ??= file;
  }
}

if (!ganttChunk) {
  throw new Error('Bundle analysis could not identify the lazy Syncfusion Gantt chunk.');
}

console.log(`Verified ${initialScripts.length} initial chunks and lazy Syncfusion Gantt chunk ${ganttChunk}; ${bundleFiles.length} JavaScript bundles inspected.`);
