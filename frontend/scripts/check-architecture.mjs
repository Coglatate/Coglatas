import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RETIRED_UI_VENDOR_PATTERN = /@syncfusion\/|assets\/vendor\/syncfusion\/|\bejs-(?:grid|gantt)\b|\bregisterLicense\s*\(/iu;
const RETIRED_BUILD_BINDING_PATTERN = /@syncfusion\/|\bsecrets\.SYNCFUSION_LICENSE\b|\bid=syncfusion_license\b|^\s*SYNCFUSION_LICENSE(?:_FILE)?\s*:|\bnpm[^\r\n]+\brun\s+(?:build:(?:hosted:)?licensed|syncfusion:activate)\b/imu;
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

export function findRetiredUiVendorBuildBindings(sources) {
  return sources.filter(({ source }) => RETIRED_BUILD_BINDING_PATTERN.test(source)).map(({ path }) => path);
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
const buildBindings = [
  '../../Dockerfile',
  '../../src/Coglatas.Web/Coglatas.Web.csproj',
  '../../infra/compose/dev/local.yml',
  '../../infra/compose/test/real-backend-smoke.yml',
  '../../deploy/onprem/compose.yml',
  '../../docker-compose.yml',
  ...((await readdir(new URL('../../.github/workflows/', import.meta.url)))
    .filter((name) => /\.ya?ml$/u.test(name)).map((name) => '../../.github/workflows/' + name)),
];
const buildOffenders = findRetiredUiVendorBuildBindings(await Promise.all(buildBindings.map(async (path) =>
  ({ path, source: await readFile(new URL(path, import.meta.url), 'utf8') }))));
const dhtmlxOffenders = findDisallowedDhtmlxImports(typescriptSources);
const signalrOffenders = findDisallowedSignalrImports(typescriptSources);
const enterpriseOffenders = findAgGridEnterpriseImports(typescriptSources);
const legacyThemeOffenders = findLegacyThemeTokens(textSources);
if (offenders.length || buildOffenders.length || dhtmlxOffenders.length || signalrOffenders.length || enterpriseOffenders.length || legacyThemeOffenders.length) {
  const messages = [];
  if (offenders.length) {messages.push(`Retired UI vendor code, styles, or license registration:\n${offenders.join('\n')}`);}
  if (buildOffenders.length) {messages.push('Retired UI vendor build bindings:\n' + buildOffenders.join('\n'));}
  if (dhtmlxOffenders.length) {messages.push(`Direct DHTMLX imports outside the Coglatas adapter boundary:\n${dhtmlxOffenders.join('\n')}`);}
  if (signalrOffenders.length) {messages.push(`SignalR imports outside the Coglatas realtime transport boundary:\n${signalrOffenders.join('\n')}`);}
  if (enterpriseOffenders.length) {messages.push(`AG Grid Enterprise imports are not approved:\n${enterpriseOffenders.join('\n')}`);}
  if (legacyThemeOffenders.length) {messages.push(`Legacy or undefined theme tokens must use the canonical --coglatas-color-* contract:\n${legacyThemeOffenders.join('\n')}`);}
  throw new Error(messages.join('\n'));
}
