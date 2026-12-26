import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const maxBuffer = 16 * 1024 * 1024;
const permissiveLicenses = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'Zlib']);
const vendorReferences = 'syncfusion|ag-grid-enterprise|ag-grid-angular|ag-grid-community|dhtmlx';
const vendorNames = /^(?:@syncfusion\/|ag-grid-|@ag-grid-|dhtmlx-gantt$)/u;

function git(...args) {
  return execFileSync('git', ['-C', repository, ...args], { maxBuffer });
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function classifyLicense(name, license) {
  if (name.startsWith('@syncfusion/')) { return 'conditional-vendor'; }
  if (name === 'ag-grid-enterprise' || name.startsWith('@ag-grid-enterprise/')) { return 'prohibited-commercial-edition'; }
  if (permissiveLicenses.has(license)) { return 'permissive-metadata'; }
  if (/^(?:A?GPL|LGPL|MPL|EPL|SSPL)(?:-|$)/u.test(license ?? '')) { return 'prohibited-license'; }
  return license ? 'review-required' : 'unknown';
}

function inventoryLock(path, bytes) {
  const lock = JSON.parse(bytes);
  const root = lock.packages?.[''];
  if (!root) { throw new Error('Unsupported npm lockfile: ' + path); }

  const declared = { ...root.dependencies, ...root.devDependencies, ...root.optionalDependencies };
  const entries = Object.keys(lock.packages).filter(Boolean).sort().map((location) => {
    const item = lock.packages[location];
    const name = item.name ?? location.split('node_modules/').at(-1);
    const license = typeof item.license === 'string' ? item.license : null;
    return {
      name,
      location,
      version: item.version ?? null,
      license,
      classification: classifyLicense(name, license),
      direct: location === 'node_modules/' + name && Object.hasOwn(declared, name),
      developmentOnly: item.dev === true,
      integrity: item.integrity ?? null,
    };
  });
  return {
    path,
    sha256: sha256(bytes),
    counts: Object.fromEntries(
      Object.entries(Object.groupBy(entries, (entry) => entry.classification))
        .map(([classification, packages]) => [classification, packages.length]),
    ),
    entries,
  };
}

function angularAssets(path, bytes) {
  const config = JSON.parse(bytes);
  return Object.entries(config.projects ?? {}).flatMap(([project, definition]) =>
    Object.entries(definition.architect ?? definition.targets ?? {}).flatMap(([target, settings]) =>
      Object.entries({ defaults: settings.options, ...settings.configurations }).flatMap(([configuration, options]) => [
        ...(options?.assets ?? []).map((asset) => {
          const descriptor = typeof asset === 'string' ? { input: asset } : asset;
          const { input, glob, output } = descriptor;
          return { path, project, target, configuration, input, glob, output };
        }),
        ...(options?.styles ?? []).filter((style) => typeof style === 'object' && style.inject === false)
          .map(({ input, bundleName, inject }) => ({ path, project, target, configuration, input, bundleName, inject }))
      ]),
    ),
  );
}

function findVendorPaths(revision) {
  const scopes = ['frontend', 'coglatas-frontend', 'src/Coglatas.Web', 'scripts', 'tests', '.github', 'infra', 'deploy', 'Dockerfile', '.dockerignore', 'THIRD_PARTY_NOTICES.md'];
  try {
    const matches = git('grep', '-z', '-l', '-i', '-E', vendorReferences, revision, '--', ...scopes).toString().split('\0');
    return matches.filter(Boolean).map((match) => match.slice(revision.length + 1)).sort();
  } catch (error) {
    // git grep returns 1 when a future clean tree has no matches.
    if (error.status === 1) { return []; }
    throw error;
  }
}

export function summarizeStylesheet(css) {
  const embeddedAssets = [];
  const externalHosts = new Set();
  for (const match of css.matchAll(/url\(\s*["']?([^"'()\s]+)["']?\s*\)/giu)) {
    const value = match[1];
    const data = value.match(/^data:([^;,]*)(?:;[^;,]+)*;base64,([A-Za-z0-9+/=]+)$/iu);
    if (data) {
      const bytes = Buffer.from(data[2], 'base64');
      embeddedAssets.push({ mediaType: data[1], bytes: bytes.length, sha256: sha256(bytes) });
    } else if (/^(?:https?:)?\/\//iu.test(value)) {
      const url = URL.parse(value, 'https://example.invalid');
      if (url) { externalHosts.add(url.hostname); }
    }
  }
  return {
    fontFaces: [...css.matchAll(/@font-face\s*\{([^}]+)\}/giu)].map(([, rule]) =>
      /font-family\s*:\s*([^;]+)/iu.exec(rule)?.[1].trim().replace(/^["']|["']$/gu, '') ?? null),
    externalHosts: [...externalHosts].sort(),
    embeddedAssets,
  };
}

function readOutputFiles(root, directory = '') {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = directory ? directory + '/' + entry.name : entry.name;
    if (entry.isDirectory()) { return readOutputFiles(root, path); }
    if (!entry.isFile()) { throw new Error('Unexpected artifact entry: ' + path); }

    const contents = readFileSync(join(root, path));
    const file = { path, bytes: contents.length, sha256: sha256(contents) };
    if (path.endsWith('.css')) {
      file.css = summarizeStylesheet(contents.toString('utf8'));
    } else if (/\.[cm]?js$/u.test(path)) {
      const source = contents.toString('utf8');
      file.vendorMarkers = ['ag-grid-angular', 'AG Grid:', 'ejs-grid', 'ejs-gantt', '@syncfusion/', 'dhtmlx-schedule-renderer',
        'app-syncfusion-data-grid', 'coglatas-syncfusion-grid']
        .filter((marker) => source.includes(marker));
    }
    return [file];
  });
}

function buildArtifact(root, revision) {
  const marker = readFileSync(join(root, 'artifacts', 'ci', 'frontend-build-sha'), 'utf8').trim();
  if (marker !== revision) { throw new Error('Frontend build SHA does not match the requested revision.'); }

  return ['frontend/dist/coglatas-web', 'frontend/storybook-static'].map((path) => ({
    path,
    files: readOutputFiles(join(root, path)).sort((left, right) => left.path.localeCompare(right.path, 'en')),
  }));
}

export function collectInventory(ref, artifactRoot) {
  const revision = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').toString().trim();
  const paths = git('ls-tree', '-r', '--name-only', '-z', revision).toString().split('\0').filter(Boolean).sort();
  const readAtRevision = (path) => git('show', '--no-textconv', revision + ':' + path);
  const lockfiles = paths.filter((path) => /(^|\/)package-lock\.json$/u.test(path))
    .map((path) => inventoryLock(path, readAtRevision(path)));
  const angularConfigs = paths.filter((path) => /(^|\/)angular\.json$/u.test(path));
  const sourceAssets = angularConfigs.flatMap((path) => {
    const workspace = path.slice(0, -'angular.json'.length);
    return paths.filter((entry) => entry.startsWith(workspace + 'public/') || entry.startsWith(workspace + '.storybook/') ||
      entry.startsWith(workspace + 'src/assets/') || entry.startsWith(workspace + 'src/stories/assets/') ||
      entry.startsWith(workspace + 'src/third-party/'))
      .map((entry) => ({ path: entry, sha256: sha256(readAtRevision(entry)) }));
  });
  return {
    revision,
    lockfiles,
    uiVendorPackages: lockfiles.flatMap(({ path, entries }) =>
      entries.filter(({ name }) => vendorNames.test(name)).map((entry) => ({ lockfile: path, ...entry }))),
    angularAssets: angularConfigs.flatMap((path) => angularAssets(path, readAtRevision(path))),
    sourceAssets,
    vendorReferencePaths: findVendorPaths(revision),
    frontendArtifact: artifactRoot ? buildArtifact(artifactRoot, revision) : null,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values } = parseArgs({
    options: {
      revision: { type: 'string', default: 'HEAD' },
      'artifact-root': { type: 'string' },
    },
  });
  const report = collectInventory(values.revision, values['artifact-root']);
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}
