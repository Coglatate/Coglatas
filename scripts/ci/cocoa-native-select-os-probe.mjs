import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const parent = 'd20eacc6e07e5f77825781e6e7415166445736d1';
const draftBase = '553b8b85553853917c9180ecefa055bc0e39cf0f';
const version = '1.64.1';
const revision = '2370';
const keys = [['Space', 49], ['ArrowDown', 125], ['Enter', 36]];
const path = '/native-select';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const command = (file, args, timeout = 4000) =>
  execFileSync(file, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 }).trim();

// The stock runner already provisions System Events permission. Any actual
// grant, process, or window failure stops this arm without sending a key.
const sendKey = `on run argv
  set ownedPID to (item 1 of argv) as integer
  set fixtureTitle to item 2 of argv
  set boundedKey to (item 3 of argv) as integer
  if boundedKey is not in {12, 36, 49, 125} then return "invalid-key"
  try
    tell application "System Events"
      set candidates to every application process whose unix id is ownedPID
      if (count of candidates) is not 1 then return "owned-process-absent"
      set ownedApp to item 1 of candidates
      if (count of windows of ownedApp) is not 1 then return "owned-window-unproven"
      if (name of window 1 of ownedApp) is not fixtureTitle then return "fixture-title-unmatched"
      if frontmost of ownedApp is false then return "owned-process-not-frontmost"
      key code boundedKey
      return "sent"
    end tell
  on error number reason
    if reason is in {-1743, -1719, -25211} then return "existing-access-unavailable"
    return "system-events-error"
  end try
end run`;

// The public AX API returns Boolean. The public Apple Events API takes a
// const AEAddressDesc pointer, two FourCharCodes and Boolean, and returns OSStatus.
// A zero Boolean requests no prompt. Use the descriptor's own opaque pointer.
const gatedSend = `function run(argv) {
  let stage = 'framework-import';
  try {
    ObjC.import('Foundation');
    ObjC.import('CoreServices');
    ObjC.import('ApplicationServices');
    stage = 'accessibility-symbol';
    if (typeof $.AXIsProcessTrusted !== 'function') {
      ObjC.bindFunction('AXIsProcessTrusted', ['unsigned char', []]);
    }
    if (typeof $.AXIsProcessTrusted !== 'function') return stage;
    stage = 'accessibility-check';
    const trusted = $.AXIsProcessTrusted();
    if (trusted === false || trusted === 0) return 'accessibility-not-trusted';
    if (trusted !== true && trusted !== 1) return 'accessibility-result-invalid';
    stage = 'apple-events-symbol';
    if (typeof $.AEDeterminePermissionToAutomateTarget !== 'function') {
      ObjC.bindFunction('AEDeterminePermissionToAutomateTarget',
        ['int', ['void*', 'unsigned int', 'unsigned int', 'unsigned char']]);
    }
    if (typeof $.AEDeterminePermissionToAutomateTarget !== 'function') return stage;
    stage = 'target-descriptor';
    const address = $.NSAppleEventDescriptor.descriptorWithBundleIdentifier('com.apple.systemevents');
    if (!address || !Number.isSafeInteger(address.descriptorType) || address.descriptorType === 0) return stage;
    stage = 'target-descriptor-pointer';
    const pointer = address.aeDesc;
    if (!pointer) return stage;
    stage = 'apple-events-check';
    const everyEvent = 0x2a2a2a2a;
    const access = $.AEDeterminePermissionToAutomateTarget(pointer, everyEvent, everyEvent, 0);
    if (access === -600) return 'system-events-not-running';
    if (access === -1743) return 'apple-events-not-permitted';
    if (access === -1744) return 'apple-events-consent-required';
    if (access !== 0) return 'apple-events-result-unrecognized';
    stage = 'granted:apple-script-execute';
    const result = $.NSAppleScript.alloc.initWithSource(argv[0]).executeAndReturnError(null);
    stage = 'granted:apple-script-result';
    const category = result && ObjC.unwrap(result.stringValue);
    return category ? 'granted:' + category : stage;
  } catch (error) {
    return stage;
  }
}`;

function bounded(work) {
  let timer;
  return Promise.race([work, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('bounded-timeout')), 6000);
  })]).finally(() => clearTimeout(timer));
}

function verifyCheckout(report) {
  const git = (...args) => command('git', args);
  report.source = git('rev-parse', 'HEAD');
  report.tree = git('rev-parse', 'HEAD^{tree}');
  report.parent = git('rev-parse', 'HEAD^');
  report.draftBase = git('rev-parse', 'HEAD^^');
  assert.match(process.env.EXPECTED_HEAD ?? '', /^[a-f0-9]{40}$/u);
  assert.equal(report.source, process.env.EXPECTED_HEAD);
  assert.equal(report.parent, parent);
  assert.equal(report.draftBase, draftBase);
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
}

function verifyHost(report) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.GITHUB_REPOSITORY, 'Coglatate/Coglatas');
  assert.equal(process.env.GITHUB_EVENT_NAME, 'pull_request');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(process.env.RUNNER_OS, 'macOS');
  assert.equal(process.env.RUNNER_ARCH, 'ARM64');
  assert.equal(process.platform, 'darwin');
  assert.equal(process.arch, 'arm64');
  assert.equal(process.version, 'v26.15.1');
  report.macOS = command('/usr/bin/sw_vers', ['-productVersion']);
  report.macOSBuild = command('/usr/bin/sw_vers', ['-buildVersion']);
  assert.match(report.macOS, /^26(?:\.|$)/u);
  assert.match(report.macOSBuild, /^[A-Z0-9a-z]+$/u);
}

// The Cocoa launcher retains one shell parent above the exact app executable.
function exactCocoaPid(launcherPid, executable) {
  const lines = command('/bin/ps', ['-axo', 'pid=,ppid=,command=']).split('\n');
  const candidates = lines.flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    if (!match || Number(match[2]) !== launcherPid) return [];
    return match[3].startsWith(executable + ' ') ? [Number(match[1])] : [];
  });
  assert.equal(candidates.length, 1);
  return candidates[0];
}

function nativeKey(proof, keyCode) {
  assert.match(proof.title, /^Coglatas Cocoa Select [a-f0-9]{24}$/u);
  assert.ok(Number.isSafeInteger(proof.pid) && proof.pid > 1);
  assert.equal(exactCocoaPid(proof.launcherPid, proof.executable), proof.pid);
  assert.ok([12, 36, 49, 125].includes(keyCode));
  // BrowserWindowController updates the NSWindow title with this exact prefix.
  const script = sendKey.replace('on run argv', 'on run\n  set argv to {' + proof.pid +
    ', "🎭 Playwright: ' + proof.title + '", ' + keyCode + '}');
  try {
    const output = command('/usr/bin/osascript', ['-l', 'JavaScript', '-e', gatedSend, script]);
    const rejected = ['framework-import', 'accessibility-symbol', 'accessibility-check', 'accessibility-not-trusted',
      'accessibility-result-invalid', 'apple-events-symbol', 'target-descriptor', 'target-descriptor-pointer',
      'apple-events-check', 'system-events-not-running', 'apple-events-not-permitted',
      'apple-events-consent-required', 'apple-events-result-unrecognized'];
    if (rejected.includes(output)) return { grantVerified: false, category: output };
    const guarded = ['sent', 'owned-process-absent', 'owned-window-unproven', 'fixture-title-unmatched',
      'owned-process-not-frontmost', 'existing-access-unavailable', 'system-events-error',
      'apple-script-execute', 'apple-script-result'];
    const category = output.slice('granted:'.length);
    if (output.startsWith('granted:') && guarded.includes(category)) return { grantVerified: true, category };
    return { grantVerified: false, category: 'system-events-output-unrecognized' };
  } catch {
    return { grantVerified: false, category: 'system-events-command-failed' };
  }
}

function consoleCategory(text, origin) {
  const iconPrefix = 'Refused to load ' + origin + '/favicon.ico because it ';
  const iconRules = ['does not appear in the img-src directive',
    'appears in neither the img-src directive nor the default-src directive',
    'does not appear in the default-src directive'];
  if (iconRules.some(rule => text === iconPrefix + rule + ' of the Content Security Policy.')) {
    return 'fixture-icon-csp-block';
  }
  if (/Content(?:-| )Security(?:-| )Policy/u.test(text)) return 'csp-other';
  if (text.startsWith('Failed to load resource:')) return 'resource-load';
  return 'other';
}

const fixture = title => '<!doctype html><html lang="en"><meta charset="utf-8"><title>' + title + '</title>' + `
<main><label for="workspace">Workspace</label><select id="workspace">
<option value="" selected>Choose a workspace</option><option value="first">First fixture option</option>
<option value="second">Second fixture option</option></select>
<label for="key-control">Keyboard control</label><input id="key-control" autocomplete="off"></main></html>`;

async function observe(webkit, executable, origin, title, result) {
  let browserServer;
  let cocoaPid;
  try {
    result.stage = 'owned-browser-launch';
    browserServer = await webkit.launchServer({ host: '127.0.0.1', headless: false, timeout: 12_000 });
    const launcherPid = browserServer.process().pid;
    assert.ok(Number.isSafeInteger(launcherPid) && launcherPid > 1);
    result.stage = 'owned-cocoa-process';
    cocoaPid = exactCocoaPid(launcherPid, executable);
    result.ownedCocoaProcessVerified = true;
    const endpoint = new URL(browserServer.wsEndpoint());
    assert.equal(endpoint.hostname, '127.0.0.1');
    const browser = await webkit.connect(endpoint.href, { timeout: 5000 });
    result.browserVersion = browser.version();
    assert.equal(result.browserVersion, '27.2');
    const context = await bounded(browser.newContext({ viewport: null }));
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && [path, '/favicon.ico'].includes(url.pathname)) return route.continue();
      result.unexpectedRequests++;
      return route.abort();
    });
    const page = await bounded(context.newPage());
    page.on('pageerror', () => result.pageErrors++);
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) {
        result.consoleWarningsOrErrors++;
        result.consoleCategories[consoleCategory(message.text(), origin)]++;
      }
    });
    result.stage = 'fixture-ready';
    assert.equal((await page.goto(origin + path, { timeout: 6000 }))?.status(), 200);
    await bounded(page.bringToFront());
    assert.equal(await bounded(page.title()), title);
    await bounded(page.evaluate(() => {
      const select = document.querySelector('#workspace');
      const control = document.querySelector('#key-control');
      const events = [];
      const names = new Map([[' ', 'Space'], ['ArrowDown', 'ArrowDown'], ['Enter', 'Enter'], ['q', 'neutral-letter']]);
      for (const kind of ['keydown', 'keyup', 'input', 'change']) {
        document.addEventListener(kind, event => {
          if (events.length >= 48 || (event.target !== select && event.target !== control)) return;
          events.push({ kind, target: event.target === select ? 'select' : 'control',
            trusted: event.isTrusted, key: names.get(event.key) ?? null });
        }, true);
      }
      window.readNativeSelect = () => ({
        focused: document.activeElement === select ? 'select' : document.activeElement === control ? 'control' : 'other',
        documentFocused: document.hasFocus(), selectedIndex: select.selectedIndex,
        popupOpen: CSS.supports('selector(select:open)') ? select.matches(':open') : null,
        neutralLetterEntered: control.value === 'q', events: [...events],
      });
    }));
    const capture = () => bounded(page.evaluate(() => window.readNativeSelect()));
    const select = page.getByRole('combobox', { name: 'Workspace', exact: true });
    const deliver = (key, code) => {
      const { grantVerified, category } = nativeKey({ pid: cocoaPid, launcherPid, executable, title }, code);
      result.deliveries.push({ key, grantVerified, delivery: category });
      assert.equal(grantVerified, true);
      assert.equal(category, 'sent');
    };
    if (result.mode === 'system-events') {
      result.stage = 'os-key-positive-control';
      const control = page.getByRole('textbox', { name: 'Keyboard control', exact: true });
      await control.focus({ timeout: 4000 });
      const before = await capture();
      assert.equal(before.focused, 'control');
      assert.equal(before.documentFocused, true);
      assert.equal(before.neutralLetterEntered, false);
      deliver('neutral-letter', 12);
      await page.waitForFunction(() => window.readNativeSelect().neutralLetterEntered, null, { timeout: 3000 });
      const after = await capture();
      result.nativePositiveControl = after.events.some(event =>
        event.target === 'control' && event.kind === 'keydown' && event.key === 'neutral-letter' && event.trusted);
      assert.equal(result.nativePositiveControl, true);
    }
    result.stage = 'select-initial-focus';
    await select.focus({ timeout: 4000 });
    const before = await capture();
    assert.equal(before.focused, 'select');
    assert.equal(before.documentFocused, true);
    assert.equal(before.selectedIndex, 0);
    assert.equal(before.popupOpen, false);
    for (const [key, code] of keys) {
      result.stage = 'select-key-' + key;
      if (result.mode === 'system-events') deliver(key, code);
      else await bounded(page.keyboard.press(key));
      await delay(250);
    }
    result.stage = 'select-final-observation';
    const observed = await capture();
    result.observed = observed;
    const userEvent = kind => observed.events.some(event => event.target === 'select' && event.kind === kind && event.trusted);
    result.selection = observed.selectedIndex === 1 && observed.popupOpen === false &&
      userEvent('input') && userEvent('change') ? 'first-option-committed'
      : observed.selectedIndex === 0 ? 'placeholder-retained' : 'other-state';
    if (result.mode === 'playwright-protocol') assert.ok(userEvent('keydown'));
    result.stage = 'observed';
  } catch {
    result.failureStage = result.stage;
  } finally {
    if (browserServer) {
      result.browserClosed = await bounded(browserServer.close()).then(() => true, () => false);
      if (!result.browserClosed) result.forcedCleanup = await bounded(browserServer.kill()).then(() => true, () => false);
      const child = browserServer.process();
      result.launcherExited = child.exitCode !== null || child.signalCode !== null;
      if (cocoaPid) {
        try {
          process.kill(cocoaPid, 0);
          result.ownedCocoaExited = false;
        } catch (error) {
          result.ownedCocoaExited = error.code === 'ESRCH';
        }
      }
    }
  }
}

const report = { scope: 'Cocoa OS-keyboard standalone native-select comparison', node: process.version, playwright: version,
  webkitRevision: revision, run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
  image: process.env.ImageOS, imageVersion: process.env.ImageVersion, stage: 'source-admission', cases: [] };
let scratch;
let server;
try {
  verifyCheckout(report);
  report.stage = 'host-admission';
  verifyHost(report);
  report.stage = 'locked-browser';
  scratch = await mkdtemp(join(await realpath(process.env.RUNNER_TEMP), 'coglatas-os-select-'));
  process.env.PLAYWRIGHT_BROWSERS_PATH = join(scratch, 'browsers');
  const lock = await readFile('package-lock.json');
  report.lockfileSha256 = sha(lock);
  assert.equal(report.lockfileSha256, '31a56585531734246eb332da7289a51c33641838f9d4b4fb3052ffa1d60ddc0e');
  command('npm', ['install', '--prefix', scratch, '--no-save', '--package-lock=false',
    '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/', 'npm@11.17.0'], 120_000);
  const npm = join(scratch, 'node_modules/npm/bin/npm-cli.js');
  report.npm = command(process.execPath, [npm, '--version']);
  assert.equal(report.npm, '11.17.0');
  command(process.execPath, [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], 120_000);
  const require = createRequire(join(process.cwd(), 'package-lock.json'));
  const packages = JSON.parse(lock).packages;
  for (const name of ['@playwright/test', 'playwright', 'playwright-core']) {
    assert.equal(packages['node_modules/' + name].version, version);
    assert.equal(require(name + '/package.json').version, version);
  }
  const pins = JSON.parse(await readFile(join(dirname(require.resolve('playwright-core/package.json')), 'browsers.json'))).browsers;
  assert.ok(pins.some(pin => pin.name === 'webkit' && pin.revision === revision && pin.browserVersion === '27.2'));
  command(process.execPath, [join(dirname(require.resolve('playwright/package.json')), 'cli.js'), 'install', 'webkit'], 120_000);
  const { webkit } = require('playwright');
  const launcher = await realpath(webkit.executablePath());
  assert.equal(launcher, join(process.env.PLAYWRIGHT_BROWSERS_PATH, 'webkit-' + revision, 'pw_run.sh'));
  const executable = await realpath(join(dirname(launcher), 'Playwright.app/Contents/MacOS/Playwright'));
  assert.equal(executable, join(dirname(launcher), 'Playwright.app/Contents/MacOS/Playwright'));
  report.launcherSha256 = sha(await readFile(launcher));
  report.executableSha256 = sha(await readFile(executable));
  report.fixtureShapeSha256 = sha(fixture('Coglatas Cocoa Select fixture-title'));
  report.stage = 'loopback-admission';
  let title;
  server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === path) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; form-action 'none'; base-uri 'none'" }).end(fixture(title));
    } else {
      response.writeHead(request.method === 'GET' && request.url === '/favicon.ico' ? 204 : 404).end();
    }
  });
  await bounded(new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  report.stage = 'same-browser-comparison';
  for (const mode of ['system-events', 'playwright-protocol']) {
    title = 'Coglatas Cocoa Select ' + randomBytes(12).toString('hex');
    const result = { mode, deliveries: [], pageErrors: 0, consoleWarningsOrErrors: 0, unexpectedRequests: 0,
      consoleCategories: { 'fixture-icon-csp-block': 0, 'csp-other': 0, 'resource-load': 0, other: 0 } };
    report.cases.push(result);
    await observe(webkit, executable, origin, title, result);
    if (!result.launcherExited || result.ownedCocoaExited === false) break;
  }
  verifyCheckout(report);
  report.stage = 'complete';
} catch {
  report.failureStage = report.stage;
} finally {
  if (server) {
    report.listenerClosed = await bounded(new Promise(resolve => {
      server.close(error => resolve(!error && !server.listening));
      server.closeAllConnections();
    })).catch(() => false);
  }
  if (scratch) report.scratchRemoved = await rm(scratch, { recursive: true }).then(() => true, () => false);
  report.observationsComplete = report.stage === 'complete' && !report.failureStage &&
    report.cases.length === 2 && report.cases.every(row => row.stage === 'observed' && row.browserClosed &&
      row.launcherExited && row.ownedCocoaExited === true && row.pageErrors === 0 &&
      row.consoleWarningsOrErrors === 0 && row.unexpectedRequests === 0) &&
    report.cases[0].nativePositiveControl === true &&
    report.listenerClosed && report.scratchRemoved;
  await writeFile(join(process.env.RUNNER_TEMP, 'cocoa-native-select-os.json'), JSON.stringify(report, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 });
  if (!report.observationsComplete) process.exit(1);
}
