import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RETIRED_UI_VENDOR_PATTERN = /@syncfusion\/|assets\/vendor\/syncfusion\/|\bejs-(?:grid|gantt)\b|\bregisterLicense\s*\(/iu;
const DHTMLX_IMPORT_PATTERN = /['"]dhtmlx-gantt(?:\/[\w./-]+)?['"]/u;
export const SIGNALR_IMPORT_PATTERN = /@microsoft\/signalr/u;
export const AG_GRID_ENTERPRISE_PATTERN = /['"](?:@ag-grid-enterprise\/[\w./-]+|ag-grid-enterprise(?:\/[\w./-]+)?)['"]/u;
export const LEGACY_THEME_TOKEN_PATTERN = /--(?:coglatas-(?:surface|border|text)-|coglatas-color-(?:bg-subtle|text-warning|text-on-action)\b)/u;
const RETIRED_GRID_SELECTION_PATTERN = /\b(?:AppDataGridMigrationTarget|syncfusionGridEnabled)\b|\[migrationTarget\]/u;
const allowedSignalrPaths = ['/core/realtime/signalr-realtime.transport.ts'];

export function findRetiredUiVendorSources(sources) {
  return sources.filter(({ path, source }) =>
    RETIRED_UI_VENDOR_PATTERN.test(source) || /(?:\/syncfusion\/|\/syncfusion-[^/]+\.)/iu.test(path.replaceAll('\\', '/')))
    .map(({ path }) => path);
}

export function findDisallowedDhtmlxImports(sources) {
  return sources.filter(({ path, source }) =>
    DHTMLX_IMPORT_PATTERN.test(source) && !path.replaceAll('\\', '/').includes('/shared/ui/adapters/dhtmlx/'))
    .map(({ path }) => path);
}

export function findDisallowedSignalrImports(sources) {
  return sources
    .filter(({ path, source }) => {
      const normalizedPath = path.replaceAll('\\', '/');
      return SIGNALR_IMPORT_PATTERN.test(source) && !allowedSignalrPaths.some((allowedPath) => normalizedPath.endsWith(allowedPath));
    })
    .map(({ path }) => path);
}

export function findRetiredStandaloneGridSources(sources) {
  return sources.filter(({ path, source }) => {
    const normalizedPath = path.replaceAll('\\', '/');
    return RETIRED_GRID_SELECTION_PATTERN.test(source) ||
      (normalizedPath.endsWith('/app-data-grid.component.ts') && /\bmigrationTarget\b/u.test(source));
  }).map(({ path }) => path);
}

export function findAgGridEnterpriseImports(sources) {
  return sources.filter(({ source }) => AG_GRID_ENTERPRISE_PATTERN.test(source)).map(({ path }) => path);
}

export const findLegacyThemeTokens = (sources) =>
  sources.filter(({ source }) => LEGACY_THEME_TOKEN_PATTERN.test(source)).map(({ path }) => path);

async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map((entry) => entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)]))).flat();
}

async function textSourcesAt(url) {
  const paths = await files(fileURLToPath(new URL(url, import.meta.url)));
  return Promise.all(paths.filter((path) => /\.(?:ts|scss|html|[cm]?js|css)$/u.test(path))
    .map(async (path) => ({ path, source: await readFile(path, 'utf8') })));
}

const [activeSources, siblingSources] = await Promise.all([textSourcesAt('../src/'), textSourcesAt('../../coglatas-frontend/src/')]);
const textSources = activeSources.filter(({ path }) => path.replaceAll('\\', '/').includes('/src/app/'));
const typescriptSources = textSources.filter(({ path }) => path.endsWith('.ts'));
const offenders = findRetiredUiVendorSources([...activeSources, ...siblingSources]);
const dhtmlxOffenders = findDisallowedDhtmlxImports(typescriptSources);
const retiredGridOffenders = findRetiredStandaloneGridSources(textSources);
const signalrOffenders = findDisallowedSignalrImports(typescriptSources);
const enterpriseOffenders = findAgGridEnterpriseImports(typescriptSources);
const legacyThemeOffenders = findLegacyThemeTokens(textSources);
if (offenders.length || dhtmlxOffenders.length || retiredGridOffenders.length || signalrOffenders.length || enterpriseOffenders.length || legacyThemeOffenders.length) {
  const messages = [];
  if (offenders.length) {messages.push(`Retired UI vendor code, styles, or license registration:\n${offenders.join('\n')}`);}
  if (dhtmlxOffenders.length) {messages.push(`Direct DHTMLX imports outside the Coglatas adapter boundary:\n${dhtmlxOffenders.join('\n')}`);}
  if (retiredGridOffenders.length) {messages.push(`Retired standalone Syncfusion Grid sources:\n${retiredGridOffenders.join('\n')}`);}
  if (signalrOffenders.length) {messages.push(`SignalR imports outside the Coglatas realtime transport boundary:\n${signalrOffenders.join('\n')}`);}
  if (enterpriseOffenders.length) {messages.push(`AG Grid Enterprise imports are not approved:\n${enterpriseOffenders.join('\n')}`);}
  if (legacyThemeOffenders.length) {messages.push(`Legacy or undefined theme tokens must use the canonical --coglatas-color-* contract:\n${legacyThemeOffenders.join('\n')}`);}
  throw new Error(messages.join('\n'));
}
