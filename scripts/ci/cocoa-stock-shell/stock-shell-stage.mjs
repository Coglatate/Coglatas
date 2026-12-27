import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, readFileSync, realpathSync, writeFileSync, constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { instrumentTaskHistory } from './task-history/instrument.mjs';
import { verifyProspectiveResolution } from '../cocoa-u22-stage/prospective-r2413.mjs';

const lane = dirname(fileURLToPath(import.meta.url));
const owners = resolve(lane, 'reviewed');
const inputDigests = {
  'app-shell-real-acceptance.mjs': '39a008557e217faf566b43459887e2323200b69f7314a96d0384faf32e5616ad',
  'post-login-workspace-trace.mjs': 'e6de7d4af6bd6970c4a94e992086bc58f1a5ad5c4e510491fd16eabbeb14366c',
  'app-shell-sec02-overlay.sql': '6dd910af54e0c5ec34365a5d03548a5f02e3fa4cfc5fd48bc1ebbc14e48784ea',
  'app-shell-expire-session.sql': '42c3fd83c7b774361c8b21586942e4d4e32692175feed2ea9c1082d0aa198db3',
};
const stockImport = "'../../Coglatas/node_modules/@playwright/test/index.mjs'";
const expectedGroups = [
  'signed-out deep guard and sign-in alias',
  'normal Session login and both authorized Tenant list entries',
  'Workspace keyboard preference and guarded route priority',
  'real permitted switch and per-Tenant Shell rehydration',
  'real forbidden switch, unchanged identity and guarded foreign Workspace',
  'mobile containment and focus, viewport teardown and touch navigation',
  'scoped Workspace Owner creates a public Channel and ordinary member joins',
  'stock unsupported ProjectLinked Conversation is safely unavailable',
  'persisted sole-session expiry, intercepted 401, Shell clear and fresh login',
  'guarded canonical Conversation route',
  'legacy Conversation route',
  'U-22 Task deep link and history',
];
const stockFailurePhases = new Set([
  ...expectedGroups,
  'readiness', 'signed-out and legacy sign-in', 'dual member session setup',
  'denied actor session setup', 'sanitized browser diagnostics',
]);
const stockErrorTypes = new Set(['Error', 'AssertionError', 'TimeoutError', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError']);
const hash = value => createHash('sha256').update(value).digest('hex');
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });

function verifyOwnerInputs() {
  for (const [name, expected] of Object.entries(inputDigests)) {
    const source = join(owners, name);
    assert(lstatSync(source).isFile());
    assert.equal(hash(readFileSync(source)), expected, name + ' requires a fresh fixture review');
  }
}

function stageStock(product, directory, useProspective = false) {
  verifyOwnerInputs();
  assert.equal(realpathSync(directory), directory);
  const modules = join(product, 'node_modules');
  const stageEntry = join(modules, '@playwright/test/index.mjs');
  const entry = realpathSync(stageEntry);
  let engine;
  if (useProspective) {
    engine = verifyProspectiveResolution(product, [entry]);
    assert.deepEqual(engine, readJson(join(dirname(product), 'prospective-engine-sanitized.json')));
    assert.equal(entry, join(dirname(product), 'prospective-tooling/node_modules/@playwright/test/index.mjs'));
  } else {
    for (const name of ['@playwright/test', 'playwright-core']) {
      const dependency = join(modules, name, 'package.json');
      assert.equal(realpathSync(dependency), dependency);
      assert.equal(readJson(dependency).version, '1.64.1');
    }
    const browser = readJson(join(modules, 'playwright-core/browsers.json')).browsers.find(row => row.name === 'webkit');
    assert.equal(browser?.revision, '2370');
    assert.equal(browser?.browserVersion, '27.2');
    assert.equal(entry, stageEntry);
  }
  assert(lstatSync(entry).isFile());

  for (const name of Object.keys(inputDigests).slice(1)) {
    const target = join(directory, name);
    copyFileSync(join(owners, name), target, constants.COPYFILE_EXCL);
    assert.equal(hash(readFileSync(target)), inputDigests[name]);
  }
  const input = readFileSync(join(owners, 'app-shell-real-acceptance.mjs'), 'utf8');
  assert.equal(input.split(stockImport).length, 2);
  const redirect = JSON.stringify(pathToFileURL(entry).href);
  const relocated = input.replace(stockImport, redirect);
  assert.equal(relocated.replace(redirect, stockImport), input);
  const staged = instrumentTaskHistory(relocated);
  const observer = readFileSync(join(lane, 'task-history/observer.mjs'));
  writeFileSync(join(directory, 'task-history-observer.mjs'), observer, { flag: 'wx', mode: 0o600 });
  writeFileSync(join(directory, 'app-shell-real-acceptance.mjs'), staged, { flag: 'wx', mode: 0o600 });
  writeJson(join(directory, 'stage-sanitized.json'), {
    scope: 'cocoa-stock-shell', sourceDigests: inputDigests, stagedBrowserSha256: hash(staged),
    change: 'exact Playwright import relocation and bounded Shell failure observation', observerSha256: hash(observer),
    stockSourceLineNumbersPreserved: true, playwright: engine?.version ?? '1.64.1',
    webkit: engine ? `${engine.browserVersion}/r${engine.revision}` : '27.2/r2370',
    ...(engine && { engineArm: engine.name, prospectiveEngine: engine, stockTransformationSha256: hash(staged.replace(redirect, stockImport)) }),
  });
}

function writeFixture(directory, manifestPath, graphPath, origin, database) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u);
  assert.equal(new URL(origin).origin, origin);
  assert.match(database, /^coglatas_shell_3734_[0-9a-f]{10}$/u);
  const manifest = readJson(manifestPath);
  const graph = readJson(graphPath);
  const tenantCookieName = readJson(join(manifest.backend, 'appsettings.Test.json')).Tenancy.TenantCookieName;
  assert.match(tenantCookieName, /^[A-Za-z0-9_-]+$/u);
  const frontendManifest = join(directory, 'stock-producer.json');
  writeJson(frontendManifest, {
    headSha: manifest.source, tree: manifest.tree, indexHash: manifest.frontendIndexSha256,
    inventoryHash: manifest.frontendInventorySha256, artifact: manifest.frontend, provenance: 'local-exact',
  });
  writeJson(join(directory, 'fixture.json'), {
    ...graph, origin, database, tenantCookieName, frontendManifest, postgresqlVersion: '18.7',
    migrationCount: 122, workspaceChannelPositive: true,
    backend: {
      sha: manifest.source, marker: join(manifest.backend, 'source-sha'),
      assembly: join(manifest.backend, 'Coglatas.Web.dll'), assemblyHash: manifest.backendAssemblySha256,
    },
  });
}

function verifyStock(receiptPath, manifestPath) {
  const receipt = readJson(receiptPath);
  const manifest = readJson(manifestPath);
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.frontend, manifest.source);
  assert.equal(receipt.frontendTree, manifest.tree);
  assert.equal(receipt.backend, manifest.source);
  assert.equal(receipt.frontendIndexSha256, manifest.frontendIndexSha256);
  assert.equal(receipt.frontendProvenance, 'local-exact');
  assert.equal(receipt.engine, 'webkit');
  assert.equal(receipt.browser, '27.2');
  assert.equal(receipt.postgresqlVersion, '18.7');
  assert.equal(receipt.workspaceChannelPositive, true);
  assert.equal(receipt.externalOnlyIntercept, false);
  assert.deepEqual(receipt.completed, expectedGroups);
  assert.deepEqual(receipt.failures, []);
  assert.deepEqual(receipt.pageErrors, []);
  assert.equal(receipt.unexpectedOrigins, 0);
}

export function summarizeLegacyFailure(observation) {
  if (!observation) return null;
  const http = value => Number.isInteger(value) && value >= 100 && value <= 599;
  const controlFlags = ['workspaceMatches', 'expectedTitleInResponse', 'mappedPagePresent', 'expectedTitleInDom'];
  const markerFlags = ['shell', 'channel', 'heading', 'headingVisible', 'loading', 'sessionExpired', 'bodyHidden', 'empty'];
  const flags = (object, keys) => Object.fromEntries(keys.map(key => [key, object?.[key] === true]));
  const snapshot = observation.beforeControl;
  const beforeControl = snapshot && ['legacy', 'canonical', 'workspaces', 'sign-in', 'other'].includes(snapshot.route) &&
    ['absent', 'unselected', 'expected', 'other'].includes(snapshot.picker) &&
    markerFlags.every(key => typeof snapshot[key] === 'boolean')
    ? { route: snapshot.route, picker: snapshot.picker, ...flags(snapshot, markerFlags) } : null;
  const responses = Array.isArray(observation.browserResponses) ? observation.browserResponses : [];
  return {
    beforeControl,
    controlStatus: http(observation.detailStatus) ? observation.detailStatus : null,
    ...flags(observation, controlFlags),
    browserResponses: responses.slice(0, 12).filter(row => ['detail', 'messages'].includes(row?.kind) && http(row.status))
      .map(({ kind, status }) => ({ kind, status })),
  };
}

function summarizeStock(receiptPath, destination) {
  if (!existsSync(receiptPath)) {
    writeJson(destination, { scope: 'cocoa-stock-shell', present: false });
    return;
  }
  const receipt = readJson(receiptPath);
  verifyOwnerInputs();
  const stockLineCount = readFileSync(join(owners, 'app-shell-real-acceptance.mjs'), 'utf8').trimEnd().split('\n').length;
  assert(Array.isArray(receipt.failures) && receipt.failures.length <= expectedGroups.length + 1);
  const failures = receipt.failures.map(row => {
    assert(row && stockFailurePhases.has(row.phase) && stockErrorTypes.has(row.type));
    assert(row.sourceLine === undefined ||
      (typeof row.sourceLine === 'string' && /^[1-9]\d{0,3}$/u.test(row.sourceLine) && Number(row.sourceLine) <= stockLineCount));
    return { phase: row.phase, type: row.type, sourceLine: row.sourceLine === undefined ? null : Number(row.sourceLine) };
  });
  let failedSwitch = null;
  if (receipt.failedSwitch !== undefined) {
    const value = receipt.failedSwitch;
    assert(value && Number.isSafeInteger(value.status) && value.status >= 100 && value.status <= 599 &&
      [200, 400].includes(value.expectedStatus) && value.status !== value.expectedStatus);
    failedSwitch = { status: value.status, expectedStatus: value.expectedStatus };
  }
  const completed = Array.isArray(receipt.completed) ? receipt.completed : [];
  const events = Array.isArray(receipt.browserEvents) ? receipt.browserEvents : [];
  const phase = value => expectedGroups.includes(value) ? value : 'other';
  writeJson(destination, {
    scope: 'cocoa-stock-shell', present: true, browserStatus: receipt.status === 'passed' ? 'passed' : 'failed',
    completed: completed.filter(name => expectedGroups.includes(name)),
    failurePhases: failures.map(row => row.phase), failures, failedSwitch,
    legacyConversation: failures.some(row => row.phase === 'legacy Conversation route')
      ? summarizeLegacyFailure(receipt.observations?.legacyConversation) : null,
    pageErrorCount: Array.isArray(receipt.pageErrors) ? receipt.pageErrors.length : null,
    unexpectedOrigins: Number.isSafeInteger(receipt.unexpectedOrigins) ? receipt.unexpectedOrigins : null,
    knownPageErrors: events.filter(row => row?.kind === 'page-error').map(row => ({
      phase: phase(row.phase), kind: row.errorKind === 'XHR load error' ? 'xhr-load-error' : 'other',
      target: row.target === 'notifications' ? 'notifications' : 'other', accessControl: row.accessControl === true,
    })),
  });
}

const [mode, ...args] = process.argv.slice(2);
const modes = {
  'check-source': [verifyOwnerInputs, 0], stage: [stageStock, 2], fixture: [writeFixture, 5],
  'stage-prospective-r2413': [(product, directory) => stageStock(product, directory, true), 2],
  verify: [verifyStock, 2], summarize: [summarizeStock, 2],
};
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = modes[mode];
  assert(command && args.length === command[1]);
  if (mode === 'summarize') {
    try {
      summarizeStock(...args);
    } catch {
      console.error('Stock Shell sanitized summary validation failed.');
      process.exitCode = 1;
    }
  } else {
    command[0](...args);
  }
}
