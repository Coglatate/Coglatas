import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, readlink, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

const require = createRequire(import.meta.url);
const artifactRoot = '/work/artifact';
const target = process.env.NATIVE_IME_TARGET ?? 'storybook';
assert(['application', 'storybook'].includes(target));
const product = target === 'application';
const origin = 'http://127.0.0.1:4178';
const invitePath = '/app/register/invite';
const inviteToken = 'native-ime-fixture';
const inviteEmail = 'native-ime@example.invalid';
const windowTitle = 'Coglatas native IME proof';
const plainEngine = 'xkb:us::eng';
const mozcEngine = 'mozc-jp';
const browserExecutableSha256 = '377a9fc07b495c3b8d0ab8ec1fdfd153641759f9756fea34d8dfce4de82f5025';
const mozcExecutableHashes = {
  'ibus-mozc': '46f464835ef4e4d328ae1ace78fb712a18bebaf4dbb98c1e87d0e7b8ae595d4a',
  'mozc-server': 'bbf20e0971d85aba83ad9da75fb81b22dd95b22ae152ecb043e0e37f4e444040'
};
const readingKeys = ['n', 'i', 'h', 'o', 'n', 'n'];
const [source, tree, run, attempt, npm, image] = process.argv.slice(2);
assert.match(source, /^[0-9a-f]{40}$/);
assert.match(tree, /^[0-9a-f]{40}$/);
assert.match(run, /^\d+$/);
assert.match(attempt, /^\d+$/);
assert.equal(npm, '11.17.0');
assert.match(image, /^sha256:[0-9a-f]{64}$/);

const receipt = {
  schema: 1,
  scope: product ? 'Linux X11 Chromium IBus/Mozc on the optimized Angular Invite route with a local validation fixture'
    : 'Linux X11 Chromium IBus/Mozc on the synthetic Angular Invite Registration Storybook control',
  source, tree, run, attempt, npm, image,
  node: process.versions.node,
  status: 'fail',
  strictAllTrusted: null,
  keyboardDelivery: 'X11 XTEST',
  compositionInjection: false,
  stage: 'package identity',
  cases: {},
  blockedRequests: { outbound: 0, api: 0, other: 0 },
  pageErrors: 0
};

function command(program, ...args) {
  return execFileSync(program, args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000
  }).trim();
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function artifactInventory(root, prefix = '', files = new Map()) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      await artifactInventory(path, relative + '/', files);
    } else {
      assert(entry.isFile(), 'The frontend artifact must contain only regular files and directories.');
      files.set(relative, await sha256(path));
    }
  }
  return files;
}

async function waitFor(observe, matches) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const value = await observe();
    if (matches(value)) {
      return value;
    }
    await delay(50);
  }
  throw new Error('Timed out waiting for the required desktop or input state.');
}

async function executableProvenance(packageName, basename) {
  const manifestPath = command('dpkg', '-L', packageName).split('\n')
    .find(path => path.endsWith('/' + basename));
  assert(manifestPath, 'IME executable must be listed in the pinned package.');
  const executable = await realpath(manifestPath);
  await waitFor(async () => {
    const processes = (await readdir('/proc')).filter(entry => /^\d+$/.test(entry));
    const paths = await Promise.all(processes.map(pid => readlink(`/proc/${pid}/exe`).catch(() => null)));
    return paths.includes(executable);
  }, Boolean);
  const digest = await sha256(executable);
  assert.equal(digest, mozcExecutableHashes[packageName]);
  return { package: packageName, sha256: digest };
}

async function locateWindow(browserExecutable) {
  const windowId = await waitFor(() => {
    try {
      return command('xdotool', 'search', '--onlyvisible', '--name', '^' + windowTitle);
    } catch {
      return '';
    }
  }, result => /^\d+$/.test(result));
  const pid = command('xdotool', 'getwindowpid', windowId);
  assert.match(pid, /^\d+$/);
  assert.equal(await realpath(`/proc/${pid}/exe`), browserExecutable);
  command('xdotool', 'windowfocus', '--sync', windowId);
  return windowId;
}

function pressKeys(windowId, ...keys) {
  assert.equal(command('xdotool', 'getwindowfocus'), windowId);
  command('xdotool', 'key', '--delay', '75', ...keys);
}

function selectEngine(engine) {
  command('ibus', 'engine', engine);
  return waitFor(() => command('ibus', 'engine'), value => value === engine);
}

async function attachObserver(field) {
  await field.evaluate(input => {
    const counts = {
      start: 0, update: 0, end: 0, untrusted: 0,
      composingBeforeInput: 0, composingInput: 0, input: 0, trustedKeyDown: 0, submit: 0
    };
    let preedit = false;
    const lifecycle = [];
    const untrustedTypes = [];
    const compositionTypes = { compositionstart: 'start', compositionupdate: 'update', compositionend: 'end' };
    const recordTrust = event => {
      if (!event.isTrusted) {
        counts.untrusted += 1;
        untrustedTypes.push(event.type);
      }
    };
    for (const [type, phase] of Object.entries(compositionTypes)) {
      input.addEventListener(type, event => {
        counts[phase] += 1;
        recordTrust(event);
        lifecycle.push(phase);
        preedit = phase !== 'end' && event.data.length > 0;
      });
    }
    input.addEventListener('beforeinput', event => {
      recordTrust(event);
      counts.composingBeforeInput += Number(event.isComposing);
    });
    input.addEventListener('input', event => {
      recordTrust(event);
      counts.composingInput += Number(event.isComposing);
      counts.input += 1;
    });
    input.addEventListener('keydown', event => {
      recordTrust(event);
      counts.trustedKeyDown += Number(event.isTrusted);
    });
    input.form.addEventListener('submit', () => { counts.submit += 1; });
    window.readNativeImeState = () => ({
      counts: { ...counts },
      lifecycle: [...lifecycle],
      untrustedTypes: [...untrustedTypes],
      preedit,
      documentFocused: document.hasFocus(),
      pristine: input.classList.contains('ng-pristine'),
      dirty: input.classList.contains('ng-dirty'),
      modelValidity: input.classList.contains('ng-valid') ? 'valid'
        : input.classList.contains('ng-invalid') ? 'invalid' : 'unknown',
      valueKind: input.value === '' ? 'empty'
        : input.value === 'nihonn' ? 'fixed romaji'
        : input.value === 'にほん' ? 'fixed Japanese reading'
        : 'other'
    });
  });
}

async function runCase(page, entryUrl, readyUrl, browserExecutable, name) {
  const results = receipt.cases[name] = {};
  const engine = name === 'ordinary' ? plainEngine : mozcEngine;
  results.stage = 'load fixture';
  await page.goto(entryUrl);
  const field = page.getByTestId('invite-display-name');
  await expect(field).toBeVisible();
  await expect(page).toHaveURL(readyUrl);
  if (product) {
    const email = page.getByTestId('invite-email');
    await expect(email).toHaveAttribute('readonly', '');
    await expect(email).toHaveValue(inviteEmail);
    await expect(field).toHaveAccessibleName('Display name');
  }
  const submit = page.getByTestId('invite-submit');
  await expect(submit).toBeDisabled();
  await attachObserver(field);
  const observe = async () => {
    results.latest = await page.evaluate(() => window.readNativeImeState());
    return results.latest;
  };
  await page.evaluate(title => { document.title = title; }, windowTitle);
  await page.bringToFront();
  results.stage = 'activate window and field';
  const windowId = await locateWindow(browserExecutable);
  // Move focus from browser chrome to the web control before sending XTEST keys.
  await field.click();
  await expect(field).toBeFocused();
  results.stage = 'select engine';
  results.initial = await observe();
  try {
    results.engine = await selectEngine(engine);
  } catch (error) {
    const stderr = String(error.stderr ?? '');
    results.engineError = /Set global engine failed/.test(stderr) ? 'IBus rejected engine selection'
      : /Get global engine failed/.test(stderr) ? 'IBus did not return a selected engine'
      : /xkb layout|setxkbmap/i.test(stderr) ? 'IBus could not switch XKB layout'
      : 'Engine selection was not verified';
    throw error;
  }
  assert(results.initial.documentFocused);
  assert.equal(results.initial.valueKind, 'empty');
  assert.equal(results.initial.modelValidity, 'invalid');
  assert(results.initial.pristine);

  results.stage = 'send XTEST keys';
  if (engine === plainEngine) {
    pressKeys(windowId, ...readingKeys);
    results.final = await waitFor(observe, state => state.valueKind === 'fixed romaji' && state.dirty);
    assert.deepEqual(results.final.lifecycle, []);
    assert(results.final.counts.input > 0);
    assert(results.final.counts.trustedKeyDown >= readingKeys.length);
    assert.equal(results.final.modelValidity, 'valid');
  } else {
    pressKeys(windowId, 'Hiragana', ...readingKeys);
    results.preedit = await waitFor(observe, state => state.preedit && state.counts.update > 0);
    assert.equal(results.preedit.counts.start, 1);
    assert.equal(results.preedit.counts.end, 0);
    assert.equal(results.preedit.valueKind, 'fixed Japanese reading');
    assert(results.preedit.pristine);
    assert.equal(results.preedit.modelValidity, 'invalid');
    assert.equal(results.preedit.counts.untrusted, 0);
    assert(results.preedit.counts.trustedKeyDown >= readingKeys.length);
    assert(results.preedit.counts.composingBeforeInput > 0 && results.preedit.counts.composingInput > 0);
    receipt.engineExecutables ??= [
      await executableProvenance('ibus-mozc', 'ibus-engine-mozc'),
      await executableProvenance('mozc-server', 'mozc_server')
    ];

    const commit = name === 'commit';
    pressKeys(windowId, commit ? 'Return' : 'Escape');
    const expectedValue = commit ? 'fixed Japanese reading' : 'empty';
    results.final = await waitFor(observe, state =>
      state.counts.end > 0 && !state.preedit && state.valueKind === expectedValue && (!commit || state.dirty));
    assert.equal(results.final.counts.start, 1);
    assert.equal(results.final.counts.end, 1);
    assert.equal(results.final.lifecycle.at(0), 'start');
    assert.equal(results.final.lifecycle.at(-1), 'end');
    assert.equal(results.final.counts.trustedKeyDown, results.preedit.counts.trustedKeyDown + 1);
    assert(results.final.dirty);
    assert.equal(results.final.modelValidity, commit ? 'valid' : 'invalid');
  }

  assert.equal(results.final.counts.submit, 0);
  assert.equal(command('ibus', 'engine'), engine);
  assert.equal(page.url(), readyUrl);
  await expect(field).toBeFocused();
  await expect(submit).toBeDisabled();
  if (product) {
    pressKeys(windowId, 'Tab');
    await expect(page.getByTestId('invite-password')).toBeFocused();
    await expect(field).toHaveClass(/\bng-touched\b/);
    results.touchedByNativeTab = true;
  }
  results.stage = 'complete';
}

let context;
try {
  assert.equal(receipt.node, '26.15.1');
  receipt.ubuntuSnapshot = (await readFile('/usr/local/share/coglatas-ime/ubuntu-snapshot', 'utf8')).trim();
  assert.match(receipt.ubuntuSnapshot, /^\d{8}T\d{6}Z$/);
  const packagePins = (await readFile('/usr/local/share/coglatas-ime/packages', 'utf8')).trim().split('\n');
  receipt.packages = packagePins.map(pin => {
    const [name, version, sha256] = pin.split(' ');
    assert.match(sha256, /^[0-9a-f]{64}$/);
    assert.equal(command('dpkg-query', '--showformat=${Version}', '--show', name), version);
    return { name, version, sha256 };
  });
  receipt.locks = {
    root: await sha256('/work/package-lock.json'),
    frontend: await sha256('/work/frontend-package-lock.json')
  };
  const playwrightVersion = require('playwright/package.json').version;
  const browserManifestPath = join(dirname(require.resolve('playwright-core/package.json')), 'browsers.json');
  const browserManifest = JSON.parse(await readFile(browserManifestPath, 'utf8'));
  const browser = browserManifest.browsers.find(entry => entry.name === 'chromium');
  assert.equal(playwrightVersion, '1.64.1');
  assert.equal(browser.revision, '1248');
  assert.equal(browser.browserVersion, '156.0.8078.4');
  const browserExecutable = await realpath(chromium.executablePath());
  assert(command(browserExecutable, '--version').endsWith(browser.browserVersion));
  receipt.browser = {
    playwrightVersion, revision: browser.revision, version: browser.browserVersion,
    executableSha256: await sha256(browserExecutable)
  };
  assert.equal(receipt.browser.executableSha256, browserExecutableSha256);

  receipt.stage = 'frontend artifact identity';
  const files = await artifactInventory(artifactRoot);
  const inventoryHash = createHash('sha256');
  for (const path of [...files.keys()].sort()) {
    inventoryHash.update(JSON.stringify([path, files.get(path)]) + '\n');
  }
  const inventory = { files: files.size, inventorySha256: inventoryHash.digest('hex') };
  let entryUrl;
  let readyUrl;
  if (product) {
    assert(files.has('index.html'));
    receipt.application = { ...inventory, entrySha256: files.get('index.html'), validations: 0 };
    readyUrl = `${origin}${invitePath}`;
    entryUrl = `${readyUrl}?token=${inviteToken}`;
  } else {
    const index = JSON.parse(await readFile(join(artifactRoot, 'index.json'), 'utf8'));
    const matchingStories = Object.values(index.entries)
      .filter(entry => entry.title === 'Features/Auth/InviteRegistrationPage' && entry.exportName === 'DefaultValid');
    assert.equal(matchingStories.length, 1);
    const story = matchingStories[0].id;
    assert.match(story, /^[a-z0-9-]+--default-valid$/);
    receipt.storybook = { ...inventory, story };
    entryUrl = readyUrl = `${origin}/iframe.html?id=${story}&viewMode=story`;
  }

  receipt.stage = 'private desktop';
  // Keep the same private US XKB layout when changing IBus engines.
  command('gsettings', 'set', 'org.freedesktop.ibus.general', 'use-system-keyboard-layout', 'true');
  assert.equal(command('gsettings', 'get', 'org.freedesktop.ibus.general', 'use-system-keyboard-layout'), 'true');
  receipt.sharedXkbLayout = command('setxkbmap', '-query').match(/^layout:\s+([a-z]+)$/m)?.[1];
  assert.equal(receipt.sharedXkbLayout, 'us');
  await waitFor(() => {
    try {
      return command('ibus', 'list-engine', '--name-only').split('\n');
    } catch {
      return [];
    }
  }, engines => engines.includes(mozcEngine) && engines.includes(plainEngine));
  context = await chromium.launchPersistentContext(join(process.env.HOME, 'chromium'), {
    executablePath: browserExecutable,
    headless: false,
    serviceWorkers: 'block',
    viewport: { width: 1180, height: 790 },
    args: ['--ozone-platform=x11', '--gtk-version=3', '--disable-dev-shm-usage']
  });
  if (product) {
    await context.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
  }
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    let path = decodeURIComponent(url.pathname).slice(1);
    const method = request.method();
    const navigation = request.isNavigationRequest();
    if (product && url.origin === origin) {
      if (navigation && url.href === entryUrl) {
        path = 'index.html';
      } else if (path.startsWith('app/') && !navigation) {
        path = path.slice('app/'.length);
      }
      if (method === 'GET' && path === 'api/ui/runtime-config.js') {
        return route.fulfill({ contentType: 'text/javascript', body: 'window.__COGLATAS_FEATURE_FLAGS__ = {};' });
      }
      if (method === 'GET' && path === 'api/security/csrf-token') {
        return route.fulfill({ json: { token: inviteToken, headerName: 'X-CSRF-Token' } });
      }
      if (method === 'POST' && path === 'api/invites/validate' && request.postDataJSON()?.token === inviteToken) {
        receipt.application.validations += 1;
        return route.fulfill({ json: { valid: true, email: inviteEmail } });
      }
    }
    let reason;
    if (url.origin !== origin) {
      reason = 'outbound';
    } else if (path === 'api' || path.startsWith('api/')) {
      reason = 'api';
    } else if (method !== 'GET' || !files.has(path) || (navigation && url.href !== entryUrl)) {
      reason = 'other';
    }
    if (reason) {
      receipt.blockedRequests[reason] += 1;
      await route.abort();
    } else {
      await route.fulfill({ path: join(artifactRoot, path) });
    }
  });
  const page = context.pages()[0];
  page.on('pageerror', () => { receipt.pageErrors += 1; });
  for (const name of ['ordinary', 'commit', 'cancel']) {
    receipt.stage = name;
    await runCase(page, entryUrl, readyUrl, browserExecutable, name);
  }
  receipt.stage = 'request boundaries';
  assert.deepEqual(receipt.blockedRequests, { outbound: 0, api: 0, other: 0 });
  if (product) assert.equal(receipt.application.validations, 3);
  assert.equal(receipt.pageErrors, 0);
  receipt.strictAllTrusted = Object.values(receipt.cases).every(result => result.final.counts.untrusted === 0);
  receipt.stage = 'native event provenance';
  // In the pinned Blink build, compositionend is sent via ScopedEventQueue,
  // without setting the trust flag initialized by Event's constructor.
  // https://github.com/chromium/chromium/blob/156.0.8078.4/third_party/blink/renderer/core/editing/ime/input_method_controller.cc#L302-L315
  assert.deepEqual(receipt.cases.ordinary.final.untrustedTypes, []);
  assert.deepEqual(receipt.cases.commit.final.untrustedTypes, ['compositionend']);
  assert.deepEqual(receipt.cases.cancel.final.untrustedTypes, ['compositionend']);
  receipt.status = 'pass';
} catch {
  console.error(`Native IME verification failed during ${receipt.stage}. See the sanitized receipt.`);
  process.exitCode = 1;
} finally {
  try {
    await context?.close();
    receipt.browserClosed = true;
  } catch {
    receipt.browserClosed = false;
    receipt.status = 'fail';
    process.exitCode = 1;
  }
  await writeFile('/work/evidence/receipt.json', JSON.stringify(receipt, null, 2) + '\n');
}
