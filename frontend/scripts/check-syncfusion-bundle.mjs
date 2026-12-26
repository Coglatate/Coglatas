import { realpathSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function inspectSyncfusionBundles(index, bundles) {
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
  }

  let ganttChunk;
  for (const [file, contents] of bundles) {
    // Gantt can legitimately ship its embedded Grid. These are markers for the retired standalone adapter.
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
  return { initialCount: initialScripts.length, ganttChunk, bundleCount: bundles.size };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outputRoot = fileURLToPath(new URL('../dist/coglatas-web/', import.meta.url));
  const index = await readFile(join(outputRoot, 'index.html'), 'utf8');
  const filenames = (await readdir(outputRoot)).filter((file) => file.endsWith('.js'));
  const bundles = new Map(await Promise.all(filenames.map(async (file) =>
    [file, await readFile(join(outputRoot, file), 'utf8')])));
  const { initialCount, ganttChunk, bundleCount } = inspectSyncfusionBundles(index, bundles);
  console.log(`Verified ${initialCount} initial chunks and lazy Syncfusion Gantt chunk ${ganttChunk}; ${bundleCount} JavaScript bundles inspected for the retired Grid adapter.`);
}
