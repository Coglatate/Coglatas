import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const unknownKey = 'coglatas-parser-control-unknown';
const widgetKey = 'interactive-widget';
const indexPath = 'frontend/src/index.html';
const lockPath = 'package-lock.json';
const arms = [
  { id: 'repository-lock', playwright: '1.64.1', revision: '2370', browserVersion: '27.2' },
  { id: 'scratch-diagnostic', playwright: '1.66.1', revision: '2413' },
];

export function viewportCases(index) {
  const matches = [...index.matchAll(/<meta name="viewport" content="([^"]+)">/gu)];
  assert.equal(matches.length, 1, 'Expected one tracked viewport declaration.');
  const original = matches[0][1];
  assert.match(original, /^[a-z0-9=, -]+$/u);
  const clauses = original.split(', ');
  assert.equal(clauses.filter(clause => clause.startsWith(`${widgetKey}=`)).length, 1);
  const reduced = clauses.filter(clause => !clause.startsWith(`${widgetKey}=`)).join(', ');
  return {
    product: original,
    omitted: reduced,
    unknown: `${reduced}, ${unknownKey}=yes`,
  };
}

export function consoleCategory(type, text) {
  if (type !== 'warning' && type !== 'error') return null;
  if (text === `Viewport argument key "${widgetKey}" not recognized and ignored.`) return 'interactive-widget-unrecognized';
  if (text === `Viewport argument key "${unknownKey}" not recognized and ignored.`) return 'unknown-key-unrecognized';
  return 'other-console-warning-or-error';
}

export function parserVerdict(name, diagnostics, pageErrors, unexpectedRequests, shown) {
  if (!shown || pageErrors !== 0 || unexpectedRequests !== 0) return 'invalid-observation';
  if (name === 'omitted' && diagnostics.length === 0) return 'clean-control';
  if (name === 'unknown' && diagnostics.length === 1 && diagnostics[0].category === 'unknown-key-unrecognized') return 'unknown-control-observed';
  if (name === 'product' && diagnostics.length === 0) return 'zero-parser-diagnostics';
  if (name === 'product' && diagnostics.length === 1 && diagnostics[0].category === 'interactive-widget-unrecognized') {
    return 'interactive-widget-unrecognized';
  }
  return 'unexpected-diagnostics';
}

function command(program, args, env = process.env) {
  const output = spawnSync(program, args, { env, encoding: 'utf8', timeout: 240_000, maxBuffer: 1024 * 1024 });
  assert.equal(output.status, 0, 'Command failed.');
  return output.stdout.trim();
}

async function observe(browser, origin, name, content) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const diagnostics = [];
  let pageErrors = 0;
  let unexpectedRequests = 0;
  let stage = 'page';
  try {
    const page = await context.newPage();
    page.on('pageerror', () => pageErrors++);
    page.on('console', message => {
      const severity = message.type();
      const category = consoleCategory(severity, message.text());
      if (category) diagnostics.push({ severity, category });
    });
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.origin !== origin || ![`/${name}`, '/favicon.ico'].includes(url.pathname)) unexpectedRequests++;
    });
    stage = 'navigation';
    const response = await page.goto(`${origin}/${name}`, { waitUntil: 'load', timeout: 10_000 });
    stage = 'ready-marker';
    const marker = page.getByRole('main');
    const shown = response?.status() === 200 && page.url() === `${origin}/${name}` &&
      await marker.isVisible() && await marker.textContent() === 'Viewport parser fixture ready' &&
      await page.evaluate(() => document.readyState) === 'complete' &&
      await page.locator('meta[name="viewport"]').getAttribute('content') === content;
    return { name, shown, diagnostics, pageErrors, unexpectedRequests,
      verdict: parserVerdict(name, diagnostics, pageErrors, unexpectedRequests, shown) };
  } catch {
    return { name, shown: false, diagnostics, pageErrors, unexpectedRequests, stage, verdict: 'invalid-observation' };
  } finally {
    await context.close();
  }
}

async function browserProbe(arm, requireArm, browsersPath, origin, cases, record) {
  const playwright = requireArm('playwright');
  const metadata = JSON.parse(await readFile(join(dirname(requireArm.resolve('playwright-core/package.json')), 'browsers.json'), 'utf8'));
  assert.equal(requireArm('playwright/package.json').version, arm.playwright);
  assert.equal(requireArm('playwright-core/package.json').version, arm.playwright);
  const pin = metadata.browsers.find(entry => entry.name === 'webkit');
  assert.equal(pin.revision, arm.revision);
  const path = playwright.webkit.executablePath();
  assert(path.startsWith(join(browsersPath, `webkit-${arm.revision}`) + sep));
  await access(path);
  record.executable = basename(path);
  const browser = await playwright.webkit.launch({ headless: true, timeout: 20_000 });
  try {
    record.observedBrowser = browser.version();
    if (arm.browserVersion) assert.equal(record.observedBrowser, arm.browserVersion);
    record.plannedBrowser = pin.browserVersion;
    assert.equal(record.observedBrowser, pin.browserVersion);
    for (const [name, content] of Object.entries(cases)) record.cases.push(await observe(browser, origin, name, content));
  } finally {
    await browser.close();
    record.browserClosed = true;
  }
  assert.deepEqual(record.cases.map(observation => observation.verdict).slice(1), ['clean-control', 'unknown-control-observed']);
  assert(['zero-parser-diagnostics', 'interactive-widget-unrecognized'].includes(record.cases[0].verdict));
}

async function run(reportPath) {
  const report = { scope: 'loopback viewport parser only', passed: false, stage: 'preflight',
    node: process.version, platform: process.platform, arch: process.arch, runnerArch: process.env.RUNNER_ARCH,
    image: process.env.ImageOS, imageVersion: process.env.ImageVersion, run: process.env.GITHUB_RUN_ID,
    attempt: process.env.GITHUB_RUN_ATTEMPT, arms: [], serverClosed: null, scratchRemoved: null };
  let server;
  let scratch;
  const save = () => writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  try {
    if (process.platform === 'darwin') {
      report.host = { macOS: command('sw_vers', ['-productVersion']), build: command('sw_vers', ['-buildVersion']),
        machine: command('uname', ['-m']) };
      report.stockPostgresToolsOnPath = Object.fromEntries(['postgres', 'pg_ctl', 'psql', 'createdb', 'dropdb'].map(tool =>
        [tool, spawnSync('which', [tool], { stdio: 'ignore', timeout: 1_000 }).status === 0]));
    }
    report.source = command('git', ['rev-parse', 'HEAD']);
    report.tree = command('git', ['rev-parse', 'HEAD^{tree}']);
    report.stage = 'source-admission';
    assert.equal(report.source, process.env.EXPECTED_HEAD);
    assert.equal(command('git', ['status', '--porcelain', '--untracked-files=no']), '');
    report.stage = 'host-admission';
    assert.equal(process.platform, 'darwin');
    assert.equal(process.arch, 'arm64');
    assert.equal(process.env.RUNNER_ARCH, 'ARM64');
    assert.equal(report.host.machine, 'arm64');
    assert.match(report.host.macOS, /^26(?:\.|$)/u);
    report.stage = 'tracked-input-admission';
    assert.equal(command('git', ['rev-parse', `HEAD:${indexPath}`]), '648571a823f6f26822c02b1fd8b22c9a0899879a');
    assert.equal(command('git', ['rev-parse', `HEAD:${lockPath}`]), 'a93b117d3e3995f3446d6937ff0d0f7c66d616f2');
    const cases = viewportCases(await readFile(indexPath, 'utf8'));
    report.viewport = cases;
    const lock = JSON.parse(await readFile(lockPath, 'utf8'));
    for (const name of ['@playwright/test', 'playwright', 'playwright-core']) {
      assert.equal(lock.packages[`node_modules/${name}`].version, arms[0].playwright);
    }
    scratch = await mkdtemp(join(process.env.RUNNER_TEMP, 'coglatas-webkit-cocoa-'));
    const browsersPath = join(scratch, 'browsers');
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
    const requireLocked = createRequire(pathToFileURL(join(process.cwd(), lockPath)));
    report.stage = 'loopback-listen';
    server = createServer((request, response) => {
      const name = request.url?.slice(1);
      if (request.method === 'GET' && Object.hasOwn(cases, name)) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="${cases[name]}"><main>Viewport parser fixture ready</main>`);
      } else {
        response.writeHead(request.url === '/favicon.ico' && request.method === 'GET' ? 204 : 404).end();
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    report.stage = 'browser-arms';
    for (const arm of arms) {
      const record = { ...arm, status: 'failed', stage: 'package-install', cases: [], browserClosed: null };
      report.arms.push(record);
      try {
        const npmOptions = ['--ignore-scripts', '--no-audit', '--no-fund'];
        let requireArm = requireLocked;
        if (arm.id === 'repository-lock') {
          command('npm', ['ci', ...npmOptions]);
          assert.equal(requireArm('@playwright/test/package.json').version, arm.playwright);
        } else {
          command('npm', ['install', '--prefix', scratch, '--no-package-lock', ...npmOptions,
            `playwright@${arm.playwright}`, `playwright-core@${arm.playwright}`]);
          requireArm = createRequire(pathToFileURL(join(scratch, 'package.json')));
        }
        record.stage = 'webkit-install';
        const cli = join(dirname(requireArm.resolve('playwright/package.json')), 'cli.js');
        command(process.execPath, [cli, 'install', 'webkit']);
        record.stage = 'parser-controls';
        await browserProbe(arm, requireArm, browsersPath, origin, cases, record);
        record.status = 'observed';
        record.stage = 'complete';
      } catch {
        process.exitCode = 1;
      }
      await save();
    }
    assert.equal(command('git', ['status', '--porcelain', '--untracked-files=no']), '');
    report.passed = report.arms.every(arm => arm.status === 'observed');
    report.stage = 'complete';
  } catch {
    process.exitCode = 1;
  } finally {
    if (server) {
      report.serverClosed = await new Promise(resolve => server.close(error => resolve(!error && !server.listening)));
    }
    if (scratch) {
      await rm(scratch, { recursive: true, force: true }).catch(() => {});
      report.scratchRemoved = await access(scratch).then(() => false, error => error.code === 'ENOENT');
    }
    report.passed &&= report.serverClosed && report.scratchRemoved;
    if (!report.passed) process.exitCode = 1;
    await save();
    console.log(JSON.stringify(report));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await run(process.argv[2]);
}
