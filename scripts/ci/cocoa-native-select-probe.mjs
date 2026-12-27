import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const playwrightVersion = '1.64.1';
const webkitRevision = '2370';
const webkitVersion = '27.2';
const headlessComparator = {
  source: '9adc31b0a1f5b14456784b4c75fa0acd10874459',
  tree: '89bb39a14f7b152aca7a910f0930df6385ff470b',
  run: 52082845930,
  attempt: 1,
};
const landedRevision = '9bee4eda2e3226f9437de23df19cba543d31b373';
const landedTree = 'e812190d0dbd7ab99a3ab11edec6bcb911c73ee6';
const documentPath = '/native-select';
const actionLimit = 3_000;
const fixture = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Native select capability control</title>
<main><label for="workspace">Workspace</label><select id="workspace">
<option value="" selected>Choose a workspace</option><option value="first">First fixture option</option>
<option value="second">Second fixture option</option></select></main></html>`;
const cases = [
  { name: 'stock-end', expectedIndex: 2, keys: ['End', 'Enter'] },
  { name: 'stock-arrow-down', expectedIndex: 1, keys: ['ArrowDown', 'Enter'] },
  { name: 'explicit-popup', expectedIndex: 1, keys: ['Space', 'ArrowDown', 'Enter'] },
];

function bounded(label, action, limit = actionLimit) {
  let timer;
  return Promise.race([action, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), limit);
  })]).finally(() => clearTimeout(timer));
}

function verifyHostedMac(report) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(process.env.RUNNER_OS, 'macOS');
  assert.equal(process.env.RUNNER_ARCH, 'ARM64');
  assert.equal(process.platform, 'darwin');
  assert.equal(process.arch, 'arm64');
  assert.equal(process.version, 'v26.15.1');
  const run = (...args) => execFileSync(args[0], args.slice(1), { encoding: 'utf8', timeout: 1_000 }).trim();
  report.macOS = run('sw_vers', '-productVersion');
  report.macOSBuild = run('sw_vers', '-buildVersion');
  report.machine = run('uname', '-m');
  assert.match(report.macOS, /^26(?:\.|$)/u);
  assert.equal(report.machine, 'arm64');
}

function command(checkout, program, args, timeout = 10_000) {
  return execFileSync(program, args, { cwd: checkout, encoding: 'utf8', timeout, maxBuffer: 1024 * 1024 }).trim();
}

function verifySource(checkout, report) {
  const git = (...args) => command(checkout, 'git', args);
  report.source = git('rev-parse', 'HEAD');
  report.tree = git('rev-parse', 'HEAD^{tree}');
  report.parent = git('rev-parse', 'HEAD^');
  report.parentTree = git('rev-parse', 'HEAD^^{tree}');
  report.landedAncestor = git('rev-parse', 'HEAD^^');
  report.landedTree = git('rev-parse', 'HEAD^^^{tree}');
  assert.match(process.env.EXPECTED_HEAD ?? '', /^[a-f0-9]{40}$/u);
  assert.equal(report.source, process.env.EXPECTED_HEAD);
  assert.equal(report.parent, headlessComparator.source);
  assert.equal(report.parentTree, headlessComparator.tree);
  assert.equal(report.landedAncestor, landedRevision);
  assert.equal(report.landedTree, landedTree);
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
}

async function loadExactBrowser(checkout, report) {
  const lockPath = join(checkout, 'package-lock.json');
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  const require = createRequire(pathToFileURL(lockPath));
  for (const name of ['@playwright/test', 'playwright', 'playwright-core']) {
    assert.equal(lock.packages[`node_modules/${name}`].version, playwrightVersion);
    assert.equal(require(`${name}/package.json`).version, playwrightVersion);
  }
  const registryPath = join(dirname(require.resolve('playwright-core/package.json')), 'browsers.json');
  const registry = JSON.parse(await readFile(registryPath, 'utf8'));
  const pin = registry.browsers.find(entry => entry.name === 'webkit');
  assert.equal(pin.revision, webkitRevision);
  assert.equal(pin.browserVersion, webkitVersion);
  const { webkit } = require('playwright');
  report.stage = 'install-locked-webkit';
  const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js');
  command(checkout, process.execPath, [cli, 'install', 'webkit'], 180_000);
  const executable = webkit.executablePath();
  assert(executable.split(sep).includes(`webkit-${webkitRevision}`));
  await access(executable);
  report.stage = 'launch-locked-webkit';
  const browser = await webkit.launch({ headless: false, timeout: 12_000 });
  report.browserVersion = browser.version();
  return browser;
}

async function observeCase(browser, origin, spec, result) {
  const context = await bounded('context-create-timeout', browser.newContext({ viewport: { width: 1366, height: 900 } }));
  let page;
  try {
    page = await bounded('page-create-timeout', context.newPage());
    page.on('pageerror', () => result.pageErrors++);
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) result.warningOrErrors++;
    });
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.origin !== origin || ![documentPath, '/favicon.ico'].includes(url.pathname)) result.unexpectedRequests++;
    });
    result.stage = 'document-ready';
    const response = await page.goto(origin + documentPath, { waitUntil: 'load', timeout: actionLimit });
    const select = page.getByRole('combobox', { name: 'Workspace', exact: true });
    assert.equal(response?.status(), 200);
    assert.equal(await select.count(), 1);
    assert.equal(await select.isVisible(), true);
    await bounded('observer-setup-timeout', select.evaluate(control => {
      const values = ['', 'first', 'second'];
      const log = [];
      const started = performance.now();
      const keys = new Map([['End', 'End'], ['ArrowDown', 'ArrowDown'], ['Enter', 'Enter'], [' ', 'Space']]);
      const supported = CSS.supports('selector(select:open)');
      function read() {
        const active = document.activeElement;
        const focusedIndex = active instanceof HTMLOptionElement ? active.index : null;
        const valueClass = values.indexOf(control.value);
        return { at: Math.round(performance.now() - started), focused: active === control, focusedIndex, selectedIndex: control.selectedIndex,
          valueClass: ['placeholder', 'first', 'second'][valueClass] ?? 'other', documentHasFocus: document.hasFocus(),
          popupOpen: supported ? control.matches(':open') : null, popupOpenSupported: supported };
      }
      for (const type of ['focusin', 'focusout', 'keydown', 'keyup', 'input', 'change']) {
        document.addEventListener(type, event => {
          if (log.length >= 48) return;
          const key = event instanceof KeyboardEvent
            ? (keys.get(event.key) ?? 'other') : null;
          log.push({ event: type, key, trusted: event.isTrusted, target: event.target === control ? 'select' :
            event.target instanceof HTMLOptionElement ? 'option' : 'other', ...read() });
        }, true);
      }
      window.__nativeSelectObservation = { read, log };
    }));
    const snapshot = () => bounded('value-sample-timeout', page.evaluate(() => window.__nativeSelectObservation.read()));
    result.stage = 'initial-focus';
    await select.focus({ timeout: actionLimit });
    const first = await snapshot();
    assert(first.focused && first.selectedIndex === 0 && first.valueClass === 'placeholder');
    result.checkpoints.push({ after: 'focus', ...first });
    for (const key of spec.keys) {
      result.stage = `key-${key}`;
      await bounded('native-key-delivery-timeout', page.keyboard.press(key));
      result.checkpoints.push({ after: key, ...await snapshot() });
    }
    result.stage = 'commit-observation';
    await bounded('frame-sample-timeout', page.evaluate(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    const committed = await snapshot();
    result.checkpoints.push({ after: 'two-frames', ...committed });
    result.outcome = committed.selectedIndex === spec.expectedIndex ? 'intended-index-committed' :
      committed.selectedIndex === 0 ? 'placeholder-retained' : 'different-index';
  } catch (error) {
    result.outcome = 'observation-incomplete';
    result.failure = /timeout/iu.test(error.name + error.message) ? 'timeout' : 'observation-error';
  } finally {
    if (page) {
      result.events = await bounded('event-sample-timeout', page.evaluate(() => window.__nativeSelectObservation?.log ?? []))
        .catch(() => null);
    }
    result.contextClosed = await bounded('context-close-timeout', context.close(), 5_000).then(() => true, () => false);
  }
}

async function run(checkout, receiptPath) {
  const report = { scope: 'standalone native HTML select capability only', mode: 'headed', headless: false, headlessComparator, fixtureSha256:
    createHash('sha256').update(fixture).digest('hex'), playwright: playwrightVersion, webkitRevision,
    platform: process.platform, arch: process.arch, runnerArch: process.env.RUNNER_ARCH, image: process.env.ImageOS,
    imageVersion: process.env.ImageVersion, run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
    node: process.version, stage: 'exact-source-admission', started: false, cases: [] };
  let browser;
  let server;
  let scratch;
  const save = () => writeFile(receiptPath, JSON.stringify(report, null, 2) + '\n');
  try {
    verifySource(checkout, report);
    report.stage = 'mac26-arm64-admission';
    verifyHostedMac(report);
    report.stage = 'install-root-lock';
    scratch = await mkdtemp(join(process.env.RUNNER_TEMP, 'coglatas-native-select-'));
    process.env.PLAYWRIGHT_BROWSERS_PATH = join(scratch, 'browsers');
    command(checkout, 'npm', ['install', '--global', 'npm@11.17.0', '--ignore-scripts', '--no-audit', '--no-fund'], 90_000);
    report.npm = command(checkout, 'npm', ['--version']);
    assert.equal(report.npm, '11.17.0');
    command(checkout, 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], 180_000);
    report.stage = 'verify-locked-cocoa-webkit';
    browser = await loadExactBrowser(checkout, report);
    assert.equal(report.browserVersion, webkitVersion);
    report.stage = 'owned-loopback';
    server = createServer((request, response) => {
      if (request.method === 'GET' && request.url === documentPath) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(fixture);
      } else {
        response.writeHead(request.method === 'GET' && request.url === '/favicon.ico' ? 204 : 404).end();
      }
    });
    await bounded('bind-timeout', new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    }));
    report.started = true;
    const origin = `http://127.0.0.1:${server.address().port}`;
    report.stage = 'first-case-observations';
    for (const spec of cases) {
      const result = { ...spec, stage: 'fresh-context', outcome: 'observation-incomplete', firstAttempt: true, checkpoints: [],
        pageErrors: 0, warningOrErrors: 0, unexpectedRequests: 0, contextClosed: false, events: null };
      report.cases.push(result);
      try { await observeCase(browser, origin, spec, result); } catch { result.failure = 'context-error'; }
      await save();
    }
    report.stage = 'source-recheck';
    verifySource(checkout, report);
    report.stage = 'complete';
  } catch {
    report.failure = 'preflight-or-startup-error';
  } finally {
    report.browserClosed = browser ? await bounded('browser-close-timeout', browser.close(), 5_000).then(() => true, () => false) : null;
    report.listenerClosed = server ? await bounded('listener-close-timeout', new Promise(resolve => {
      server.close(error => resolve(!error && !server.listening));
      server.closeAllConnections();
    }), 3_000).catch(() => false) : null;
    report.scratchRemoved = scratch ? await rm(scratch, { recursive: true }).then(() => true, () => false) : null;
    report.observationsComplete = report.cases.length === cases.length && report.cases.every(result =>
      result.outcome !== 'observation-incomplete' && result.contextClosed && result.events?.some(event =>
        event.event === 'keydown' && event.trusted && event.key === result.keys[0]) &&
      result.pageErrors === 0 && result.warningOrErrors === 0 && result.unexpectedRequests === 0);
    const clean = report.browserClosed && report.listenerClosed && report.scratchRemoved;
    if (!report.observationsComplete || !clean || report.failure) process.exitCode = 1;
    await save();
    console.log(JSON.stringify(report));
    if ((browser && !report.browserClosed) || (server && !report.listenerClosed)) process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.argv.length, 5);
  assert.equal(process.argv[2], '--run-headed');
  await run(resolve(process.argv[3]), resolve(process.argv[4]));
}
