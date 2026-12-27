import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assemblePilot, readReviewedSmoke } from './prepare-u22-task-detail-pilot.mjs';
import { instrumentProjectCreate } from './project-create-observer.mjs';
import { prospective, verifyProspectiveResolution } from './prospective-r2413.mjs';

const productRevision = 'ca0fdc2ef1d940e959cd22d1be412c6c6994d586';
const productTree = 'd021e4cb55254704e53389ae0b99738eb4c56a7d';
const playwrightVersion = '1.64.1';
const pinnedWebKit = { revision: '2370', browserVersion: '27.2' };
const project = 'webkit-desktop';
const title = 'U-22 completes the same-lineage Workspace, Project, and Task journey through the real backend';
const scope = 'Exact Cocoa WebKit U-22 strict PostgreSQL journey';
const lane = dirname(fileURLToPath(import.meta.url));
const digest = value => createHash('sha256').update(value).digest('hex');
const writeNew = (file, value) => writeFileSync(file, value, { flag: 'wx', mode: 0o600 });
const writeJson = (file, value) => writeNew(file, JSON.stringify(value, null, 2) + '\n');

function contains(root, path) {
  const child = relative(root, path);
  return child !== '' && child.split(sep)[0] !== '..' && !isAbsolute(child);
}

function browserEnvironment(origin, receipt) {
  const env = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'SYSTEMROOT',
    'LANG', 'LC_ALL', 'CI', 'PLAYWRIGHT_BROWSERS_PATH', 'COGLATAS_BROWSER_SMOKE_EMAIL', 'COGLATAS_BROWSER_SMOKE_PASSWORD']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return Object.assign(env, {
    PLAYWRIGHT_BASE_URL: origin,
    COGLATAS_REAL_BACKEND_SMOKE: '1',
    COGLATAS_U22_TASK_DETAIL_PILOT_EVIDENCE: '1',
    COGLATAS_COMPAT_CRITICAL: '1',
    COGLATAS_FRONTEND_EXECUTION_EVIDENCE: '0',
    COGLATAS_PUBLIC_HTTPS_SMOKE: '0',
    COGLATAS_REAL_BACKEND_MVP0_MOBILE: '0',
    COGLATAS_REAL_BACKEND_P0_SETUP: '0',
    COGLATAS_REAL_BACKEND_SMOKE_GREP: '',
    COGLATAS_FCI04_ONLY: '0',
    COGLATAS_FCI04_GATES: '',
    COGLATAS_FUNCTIONAL_FILES_GATE: '',
    COGLATAS_ISSUE_683_EVIDENCE: '0',
    COGLATAS_U22_PILOT_RECEIPT: receipt,
  });
}

function stageInputs(product, discoveryOnly, useProspective) {
  const git = (...args) => execFileSync('git', ['-C', product, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(realpathSync(git('rev-parse', '--show-toplevel').trim()), product);
  assert.equal(git('rev-parse', 'HEAD').trim(), productRevision);
  assert.equal(git('rev-parse', 'HEAD^{tree}').trim(), productTree);
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
  const maintained = ['package-lock.json', 'playwright.config.ts', 'tests/ui/real-backend-smoke.spec.ts',
    'tests/ui/run-real-backend-playwright.mjs'].map(name => {
    const current = readFileSync(join(product, name), 'utf8');
    const committed = git('show', productRevision + ':' + name);
    assert.equal(current.replaceAll('\r\n', '\n'), committed.replaceAll('\r\n', '\n'));
    return { name, committedSha256: digest(committed) };
  });

  const modules = realpathSync(join(product, 'node_modules'));
  if (!discoveryOnly) assert.ok(contains(product, modules));
  const lock = JSON.parse(readFileSync(join(product, 'package-lock.json'), 'utf8'));
  let prospectiveEngine;
  for (const name of ['@playwright/test', 'playwright', 'playwright-core']) {
    assert.equal(lock.packages['node_modules/' + name].version, playwrightVersion);
    if (!useProspective) assert.equal(JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8')).version, playwrightVersion);
  }
  if (useProspective) {
    prospectiveEngine = verifyProspectiveResolution(product);
    assert.deepEqual(JSON.parse(readFileSync(join(dirname(product), 'prospective-engine-sanitized.json'), 'utf8')), prospectiveEngine);
  }
  const catalog = JSON.parse(readFileSync(join(modules, 'playwright-core/browsers.json'), 'utf8'));
  const webkit = catalog.browsers.find(entry => entry.name === 'webkit');
  const expectedWebKit = useProspective ? { revision: prospective.revision, browserVersion: prospective.browserVersion } : pinnedWebKit;
  assert.deepEqual({ revision: webkit.revision, browserVersion: webkit.browserVersion }, expectedWebKit);
  if (!discoveryOnly && !useProspective) {
    const require = createRequire(join(product, 'package.json'));
    const executable = realpathSync(require('playwright').webkit.executablePath());
    assert.match(executable, /[/\\]webkit-2370[/\\]/u);
  }
  return { maintained, modules, prospectiveEngine };
}

function scopedFiles(product, owned, modules, observeProjectCreate) {
  const restricted = join(owned, 'restricted');
  const tests = join(restricted, 'tests');
  mkdirSync(restricted, { mode: 0o700 });
  mkdirSync(tests, { mode: 0o700 });
  writeNew(join(restricted, 'package.json'), '{"type":"module","private":true}\n');
  symlinkSync(modules, join(restricted, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const importFile = candidate => {
    const found = [candidate, candidate + '.ts', candidate + '.mjs', candidate + '.js'].find(existsSync);
    assert.ok(found, 'Maintained import is unavailable.');
    const absolute = realpathSync(found);
    assert.ok(contains(product, absolute));
    return JSON.stringify(pathToFileURL(absolute).href);
  };
  const fragment = readFileSync(join(lane, 'u22-task-detail-pilot.fragment.ts'), 'utf8').replaceAll('\r\n', '\n');
  const original = assemblePilot(readReviewedSmoke(product, productRevision), fragment);
  let spec = original.replace(/(\bfrom\s*)(['"])(\.\.?\/[^'"]+)\2/gu,
    (_, prefix, _quote, url) => prefix + importFile(join(product, 'tests/ui', url)));
  const observer = join(lane, 'project-create-observer.mjs');
  if (observeProjectCreate) spec = instrumentProjectCreate(spec, pathToFileURL(observer).href);
  const name = 'u22-task-detail-pilot.spec.ts';
  const specPath = join(tests, name);
  writeNew(specPath, spec);
  const reporter = join(lane, 'u22-pilot-sanitized-reporter.mjs');
  const config = [
    'import maintained from ' + importFile(join(product, 'playwright.config.ts')) + ';',
    'const projects = maintained.projects.filter((project) => project.name === "webkit-desktop");',
    'const use = { ...maintained.use, ...projects[0]?.use };',
    'if (projects.length !== 1 || (use.browserName ?? use.defaultBrowserType) !== "webkit") throw new Error("The maintained WebKit desktop profile is unavailable.");',
    'if (!process.env.PLAYWRIGHT_BASE_URL) throw new Error("Explicit isolated origin required.");',
    'export default { ...maintained, projects, webServer: undefined,',
    '  testDir: ' + JSON.stringify(tests) + ',',
    '  testMatch: ' + JSON.stringify('**/' + name) + ',',
    '  outputDir: ' + JSON.stringify(join(restricted, 'playwright-output')) + ',',
    '  reporter: [[' + JSON.stringify(reporter) + ']],',
    '  workers: 1, retries: 0, forbidOnly: true,',
    '};',
    '',
  ].join('\n');
  const configPath = join(restricted, 'playwright.u22.config.ts');
  writeNew(configPath, config);
  return { restricted, configPath, specPath, originalSha256: digest(original), overlaySha256: digest(spec),
    configSha256: digest(config), reporterSha256: digest(readFileSync(reporter)),
    ...(observeProjectCreate && { projectCreateObserverSha256: digest(readFileSync(observer)) }) };
}

function run([productArg, scratchArg, mode, ...extra]) {
  assert.ok(productArg && scratchArg && !extra.length &&
    [undefined, '--discover', '--prospective-r2413', '--prospective-project-create-observation'].includes(mode));
  const discoveryOnly = mode === '--discover';
  const observeProjectCreate = mode === '--prospective-project-create-observation';
  const useProspective = mode === '--prospective-r2413' || observeProjectCreate;
  assert.ok(discoveryOnly || process.platform === 'darwin');
  const product = realpathSync(productArg);
  const scratch = realpathSync(scratchArg);
  assert.ok(scratch !== product && !contains(product, scratch));
  const owned = join(scratch, 'cocoa-u22');
  mkdirSync(owned, { mode: 0o700 });
  const stagingReceipt = join(owned, 'staging-sanitized.json');
  const browserReceipt = join(owned, 'browser-sanitized.json');
  const receipt = { scope, productRevision, productTree, playwrightVersion, webkit: pinnedWebKit, project,
    platform: process.platform, architecture: process.arch, mode: discoveryOnly ? 'discovery-only' : 'runtime',
    workers: 1, retries: 0, stage: 'preflight', status: 'failed', discovered: 0, testRuns: 0 };
  if (useProspective) {
    receipt.engineArm = prospective.name;
    receipt.playwrightVersion = prospective.version;
    receipt.webkit = { revision: prospective.revision, browserVersion: prospective.browserVersion };
  }
  if (observeProjectCreate) receipt.projectCreateObservation = true;
  try {
    const origin = process.env.PLAYWRIGHT_BASE_URL ?? (discoveryOnly ? 'http://127.0.0.1:1' : '');
    assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u);
    const url = new URL(origin);
    assert.equal(url.origin, origin);
    assert.notEqual(url.port, '4173');
    const env = browserEnvironment(origin, browserReceipt);
    if (!discoveryOnly) {
      assert.match(env.COGLATAS_BROWSER_SMOKE_EMAIL ?? '', /^[^\s@]+@example\.test$/iu);
      assert.ok(env.COGLATAS_BROWSER_SMOKE_PASSWORD);
    }
    receipt.stage = 'verify-product-and-toolchain';
    const { maintained, modules, prospectiveEngine } = stageInputs(product, discoveryOnly, useProspective);
    const { restricted, configPath, specPath, ...hashes } = scopedFiles(product, owned, modules, observeProjectCreate);
    if (useProspective) {
      assert.deepEqual(verifyProspectiveResolution(product, [configPath, specPath]), prospectiveEngine);
      receipt.prospectiveEngine = prospectiveEngine;
    }
    Object.assign(receipt, { maintained, ...hashes });
    const args = [join(modules, '@playwright/test/cli.js'), 'test', '--config', configPath, `--project=${project}`];
    receipt.stage = 'discover-one-case';
    const listing = spawnSync(process.execPath, [...args, '--list', '--reporter=list'], { cwd: product, env,
      encoding: 'utf8', timeout: 30_000 });
    writeNew(join(restricted, 'discovery.log'), (listing.stdout ?? '') + (listing.stderr ?? ''));
    assert.equal(listing.status, 0);
    assert.equal(listing.stdout.split(/\r?\n/u).filter(line => line.includes(title)).length, 1);
    assert.match(listing.stdout, /^Total: 1 test in 1 file\s*$/mu);
    receipt.discovered = 1;
    if (discoveryOnly) {
      receipt.status = 'discovered-only';
      return;
    }

    receipt.stage = 'strict-u22';
    const browserLog = openSync(join(restricted, 'browser-runner.log'), 'wx', 0o600);
    let result;
    try {
      receipt.testRuns = 1;
      result = spawnSync(process.execPath, [...args, '--workers=1', '--retries=0'], {
        cwd: product, env, stdio: ['ignore', browserLog, browserLog],
      });
    } finally {
      closeSync(browserLog);
    }
    if (existsSync(browserReceipt)) {
      const strict = JSON.parse(readFileSync(browserReceipt, 'utf8'));
      const [attempt] = strict.attempts;
      assert.equal(attempt?.engine, project);
      assert.equal(strict.discovered, 1);
      assert.equal(strict.attempts.length, 1);
      if (strict.status === 'passed') assert.equal(attempt.diagnostic?.browserVersion, receipt.webkit.browserVersion);
      assert.equal(strict.status, 'passed');
    } else {
      assert.fail('Missing strict result.');
    }
    assert.equal(result.status, 0);
    receipt.stage = 'complete';
    receipt.status = 'passed';
  } finally {
    writeJson(stagingReceipt, receipt);
    console.log(`Cocoa U-22 ${receipt.status} at ${receipt.stage}.`);
  }
}

try {
  process.umask(0o077);
  run(process.argv.slice(2));
} catch {
  console.error('Cocoa U-22 preflight or strict journey failed. Keep only the explicitly sanitized receipts for upload.');
  process.exitCode = 1;
}
