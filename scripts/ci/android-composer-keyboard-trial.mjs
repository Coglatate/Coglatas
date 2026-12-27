import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const routePath = '/app/dm/mobile-dm-1';
const conversationId = 'mobile-dm-1';
const workspaceId = 'static-workspace-1';
const csrf = 'csrf-message-mobile';
const people = ['a', 'b'].map((suffix) => ({
  userId: `mock-user-${suffix}`, displayName: `Mock User ${suffix.toUpperCase()}`,
  canRead: true, canPost: true, leftAt: null, removedAt: null,
}));
const conversation = {
  id: conversationId, workspaceId, type: 'DirectMessage', title: 'Mobile DM 1', isArchived: false,
  isLocked: false, createdAt: '2026-08-22T00:00:00Z', updatedAt: '2026-08-23T00:00:00Z',
  members: people, mentionCandidates: people.slice(1),
};

export function screenPoint(xml, { packageName, className, name, names = name ? [name] : [] }) {
  const matches = [];
  for (const node of xml.matchAll(/<node\s+([^>]+)>/gu)) {
    const attributes = Object.fromEntries([...node[1].matchAll(/([\w-]+)="([^"]*)"/gu)]
      .map((entry) => [entry[1], entry[2]]));
    if (attributes.package !== packageName ||
        (className && attributes.class !== className) ||
        (names.length && !names.some((label) => [attributes.text, attributes['content-desc']].includes(label)))) continue;
    const bounds = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/u.exec(attributes.bounds ?? '');
    if (!bounds) continue;
    const [, left, top, right, bottom] = bounds.map(Number);
    if (right > left && bottom > top) matches.push([Math.floor((left + right) / 2), Math.floor((top + bottom) / 2)]);
  }
  return matches.length === 1 ? matches[0] : null;
}

export function chromeFirstRunVisible(xml) {
  if (!/<hierarchy\b[^>]*>[\s\S]*<\/hierarchy>/u.test(xml)) return null;
  return [...xml.matchAll(/<node\s+([^>]+)>/gu)].some(([, attributes]) =>
    /(?:^|\s)package="com\.android\.chrome"/u.test(attributes) &&
    /(?:^|\s)resource-id="com\.android\.chrome:id\/signin_fre_footer"/u.test(attributes));
}

export function chromeDevToolsFetchCause(error) {
  if (error?.name === 'TimeoutError') return 'timeout';
  switch (error?.cause?.code) {
    case 'ECONNREFUSED': return 'connection-refused';
    case 'ECONNRESET': return 'connection-reset';
    case 'UND_ERR_SOCKET': return 'socket-closed';
    default: return error?.cause?.message === 'unexpected redirect' ? 'redirect' : 'other';
  }
}

export function chromeDevToolsSocketState(table) {
  const rows = table.trim().split(/\r?\n/u);
  if (!/^Num\s+RefCount\s+Protocol\s+Flags\s+Type\s+St\s+Inode\s+Path\s*$/u.test(rows[0])) return 'unreadable';
  const fields = rows.slice(1).map((row) => row.trim().split(/\s+/u))
    .find((row) => row[7] === '@chrome_devtools_remote');
  if (!fields) return 'missing';
  return fields[3] === '00010000' && fields[4] === '0001' && fields[5] === '01' ? 'listening' : 'present';
}

async function waitForChromeDevToolsSocket(readState, readiness) {
  const started = performance.now();
  const elapsed = () => Math.ceil(performance.now() - started);
  while (elapsed() < readiness.budgetMs) {
    const remaining = readiness.budgetMs - elapsed();
    if (remaining <= 0) break;
    const state = readState(Math.min(remaining, 1_000));
    readiness.initialState ??= state;
    readiness.lastState = state;
    readiness.samples++;
    readiness.elapsedMs = elapsed();
    if (state === 'listening' && readiness.elapsedMs <= readiness.budgetMs) return;
    if (readiness.elapsedMs < readiness.budgetMs) {
      await delay(Math.min(250, readiness.budgetMs - readiness.elapsedMs));
    }
  }
  readiness.elapsedMs = elapsed();
  assert.fail('Native Chrome DevTools socket did not become ready within its startup budget');
}

export function assertKeyboardGeometry(before, during) {
  assert.equal(before.viewportMeta, 'width=device-width, initial-scale=1, interactive-widget=resizes-content');
  assert.equal(during.viewportMeta, before.viewportMeta);
  assert.ok(before.visualHeight - during.visualHeight >= 80, 'Native keyboard must shrink the visual viewport');
  assert.ok(before.layoutWidth <= 860 && before.layoutWidth === during.layoutWidth, 'Keep the narrow app layout');
  assert.ok(Math.abs(during.scale - 1) <= 0.02 && during.focused, 'Require focused, unzoomed draft');
  assert.ok(during.draftUsable && during.sendUsable, 'Draft and Send must fit the visible, hit-testable viewport');
  const layoutShrink = before.layoutHeight - during.layoutHeight;
  assert.ok(layoutShrink >= 80 || Math.abs(layoutShrink) <= 2, 'Require a clear layout or visual-only resize');
  return layoutShrink >= 80 ? 'layout-and-visual' : 'visual-only';
}

export async function installMobileMessagingFixture(page, appOrigin, sent, receipt) {
  await page.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== appOrigin) {
      receipt.externalRequestsBlocked++;
      return route.abort();
    }
    if (['GET', 'HEAD'].includes(request.method())) return route.fallback();
    // Keep the static fixture offline without treating realtime negotiation as a write.
    if (request.method() === 'POST' && url.pathname === '/hubs/app/negotiate') return route.abort();
    receipt.unexpectedWritesBlocked++;
    return route.abort();
  });
  await page.route(`${appOrigin}/api/security/csrf-token`, (route) =>
    route.fulfill({ json: { token: csrf, headerName: 'X-CSRF-Token' } }));
  await page.route(`${appOrigin}/api/conversations**`, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const detail = `/api/conversations/${conversationId}`;
    const messages = `${detail}/messages`;
    if (method === 'GET') {
      if (pathname === '/api/conversations') return route.fulfill({ json: { items: [conversation] } });
      if (pathname === detail) return route.fulfill({ json: conversation });
      if (pathname === messages) return route.fulfill({ json: { items: [{
        id: 'existing-dm-1', workspaceId, conversationId, authorUserId: 'mock-user-b',
        authorDisplayName: 'Mock User B', body: 'Mobile acceptance message', version: 1,
        createdAt: '2026-08-23T00:00:00Z',
      }] } });
    }
    if (pathname === `${detail}/read` && method === 'POST') {
      receipt.fixtureReadMarkers++;
      return route.fulfill({ json: {} });
    }
    if (pathname === messages && method === 'POST') {
      const payload = request.postDataJSON();
      sent.push({ body: payload.body, csrfPresent: request.headers()['x-csrf-token'] === csrf });
      return route.fulfill({ json: {
        id: 'sent-dm-1', workspaceId, conversationId, authorUserId: 'mock-user-a', authorDisplayName: 'Mock User A',
        body: payload.body, attachments: [], clientRequestId: payload.clientRequestId,
        createdAt: '2026-08-23T00:01:00Z', isDeleted: false, version: 1,
      } });
    }
    return route.fallback();
  });
}

async function geometry(page) {
  return page.evaluate(() => {
    const viewport = window.visualViewport;
    const draft = document.querySelector('[data-testid="message-draft"]');
    const send = document.querySelector('[data-testid="send-message"]');
    const shell = document.querySelector('.app-shell');
    const main = document.querySelector('main');
    const fits = (element) => {
      if (!element || !viewport) return false;
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return box.width > 0 && box.height > 0 &&
        box.top >= viewport.offsetTop - 1 && box.bottom <= viewport.offsetTop + viewport.height + 1 &&
        box.left >= viewport.offsetLeft - 1 && box.right <= viewport.offsetLeft + viewport.width + 1 &&
        element.contains(hit);
    };
    return {
      viewportMeta: document.querySelector('meta[name="viewport"]')?.content,
      layoutHeight: document.documentElement.clientHeight,
      layoutWidth: document.documentElement.clientWidth,
      innerHeight, visualHeight: viewport?.height, visualOffsetTop: viewport?.offsetTop, scale: viewport?.scale,
      shellHeight: shell?.getBoundingClientRect().height, scrollTop: main?.scrollTop,
      focused: draft === document.activeElement,
      draftUsable: fits(draft), sendUsable: fits(send), sendEnabled: send instanceof HTMLButtonElement && !send.disabled,
    };
  });
}

async function waitFor(read, predicate, message) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const value = await read();
    if (predicate(value)) return value;
    await delay(350);
  }
  assert.fail(message);
}

async function run([appPort, cdpPort, serial, chromeVersion, receiptPath, product]) {
  assert.ok([appPort, cdpPort].every((port) => /^\d{2,5}$/u.test(port) && Number(port) <= 65535));
  assert.equal(serial, 'emulator-5554');
  assert.ok(receiptPath && product);
  const appOrigin = `http://127.0.0.1:${appPort}`;
  const cdpOrigin = `http://127.0.0.1:${cdpPort}`;
  const adbWithTimeout = (timeout, ...args) =>
    execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8', timeout }).trim();
  const adb = (...args) => adbWithTimeout(10_000, ...args);
  const readSocketState = (timeout) => {
    try {
      return chromeDevToolsSocketState(adbWithTimeout(timeout, 'shell', 'cat', '/proc/net/unix'));
    } catch {
      return 'unreadable';
    }
  };
  const imePackage = adb('shell', 'settings', 'get', 'secure', 'default_input_method').split('/')[0];
  assert.match(imePackage, /^[\w.]+$/u);
  const imeShown = () => /\b(?:mInputShown|mIsInputViewShown)=true\b/u.test(adb('shell', 'dumpsys', 'input_method'));
  const xmlPath = '/sdcard/android-composer-trial.xml';
  const hierarchy = () => {
    adb('shell', 'uiautomator', 'dump', xmlPath);
    return adb('shell', 'cat', xmlPath);
  };
  const tap = ([x, y]) => adb('shell', 'input', 'tap', String(x), String(y));
  const chromePoint = (descriptor) => screenPoint(hierarchy(), { packageName: 'com.android.chrome', ...descriptor });
  const receipt = {
    stage: 'chrome-devtools-ready', keyboard: null, requests: 0, pageErrors: 0,
    externalRequestsBlocked: 0, unexpectedWritesBlocked: 0, fixtureReadMarkers: 0,
    nativeImeVisible: false,
    devTools: {
      httpStatus: null, versionShapeValid: false, versionMatchesPackage: false,
      websocketLocalOrigin: false, websocketBrowserPath: false,
      cdpAttached: false, singleContext: false, ordinaryTabFound: false,
      firstRunMarkerVisible: null, httpFailure: null, guestSocketVisible: null,
      readiness: { budgetMs: 12_000, elapsedMs: 0, samples: 0, initialState: null, lastState: null },
    },
  };
  let browser;
  try {
    await waitForChromeDevToolsSocket(readSocketState, receipt.devTools.readiness);
    receipt.stage = 'chrome-devtools-http';
    const response = await fetch(`${cdpOrigin}/json/version`, {
      redirect: 'error', signal: AbortSignal.timeout(5_000),
    });
    receipt.devTools.httpStatus = response.status;
    receipt.stage = 'chrome-devtools-version';
    const version = await response.json();
    receipt.devTools.versionShapeValid = typeof version?.Browser === 'string' &&
      typeof version?.webSocketDebuggerUrl === 'string';
    receipt.devTools.versionMatchesPackage = version?.Browser === `Chrome/${chromeVersion}`;
    assert.equal(version.Browser, `Chrome/${chromeVersion}`);
    receipt.stage = 'chrome-devtools-websocket';
    const debuggerUrl = new URL(version.webSocketDebuggerUrl);
    receipt.devTools.websocketLocalOrigin = debuggerUrl.origin === `ws://127.0.0.1:${cdpPort}`;
    receipt.devTools.websocketBrowserPath = /^\/devtools\/browser\/[a-zA-Z0-9-]+$/u.test(debuggerUrl.pathname);
    assert.equal(debuggerUrl.origin, `ws://127.0.0.1:${cdpPort}`);
    assert.match(debuggerUrl.pathname, /^\/devtools\/browser\/[a-zA-Z0-9-]+$/u);
    receipt.stage = 'chrome-devtools-attach';
    const requireFromProduct = createRequire(join(product, 'package.json'));
    const { chromium } = requireFromProduct('playwright-core');
    browser = await chromium.connectOverCDP(debuggerUrl.href, { timeout: 8_000, noDefaults: true });
    receipt.devTools.cdpAttached = true;
    receipt.stage = 'chrome-devtools-tab';
    const contexts = browser.contexts();
    receipt.devTools.singleContext = contexts.length === 1;
    assert.equal(contexts.length, 1);
    const page = contexts[0].pages().find((tab) => tab.url() === 'about:blank');
    receipt.devTools.ordinaryTabFound = Boolean(page);
    assert.ok(page, 'Android Chrome must expose its ordinary tab without first-run prompts');
    receipt.stage = 'composer-fixture';
    page.setDefaultTimeout(6_000);
    page.on('pageerror', () => receipt.pageErrors++);
    const sent = [];
    await installMobileMessagingFixture(page, appOrigin, sent, receipt);
    receipt.stage = 'composer';
    await page.goto(appOrigin + routePath, { waitUntil: 'domcontentloaded' });
    assert.equal(page.url(), appOrigin + routePath);
    const draft = page.getByTestId('message-draft');
    await draft.scrollIntoViewIfNeeded();
    const trustedInput = await page.evaluateHandle(() => {
      const observed = { draftTouch: false, sendTouch: false, draftInput: false };
      document.addEventListener('pointerdown', (event) => {
        if (!event.isTrusted || event.pointerType !== 'touch' || !(event.target instanceof Element)) return;
        if (event.target.closest('[data-testid="message-draft"]')) observed.draftTouch = true;
        if (event.target.closest('[data-testid="send-message"]')) observed.sendTouch = true;
      }, { capture: true });
      document.addEventListener('input', (event) => {
        if (event.isTrusted && event.target instanceof Element && event.target.matches('[data-testid="message-draft"]')) {
          observed.draftInput = true;
        }
      }, { capture: true });
      return observed;
    });
    assert.equal(imeShown(), false);
    receipt.before = await geometry(page);
    receipt.stage = 'native-draft-tap';
    tap(await waitFor(() => chromePoint({
      className: 'android.widget.EditText', names: ['Message', 'Enter a message'],
    }), Boolean, 'Unique native draft target'));
    await waitFor(imeShown, Boolean, 'Android IME must be visible after the native tap');
    receipt.nativeImeVisible = true;
    receipt.stage = 'native-key';
    const key = await waitFor(() => {
      const xml = hierarchy();
      return screenPoint(xml, { packageName: imePackage, name: 'A' }) ??
        screenPoint(xml, { packageName: imePackage, name: 'a' });
    }, Boolean, 'The displayed Android IME must expose a unique A key');
    tap(key);
    const character = await waitFor(() => draft.inputValue(), (value) => /^[Aa]$/u.test(value), 'Native key must enter one character');
    receipt.trustedInput = await trustedInput.jsonValue();
    assert.ok(receipt.trustedInput.draftTouch && receipt.trustedInput.draftInput);
    receipt.stage = 'keyboard-geometry';
    receipt.during = await geometry(page);
    receipt.keyboard = assertKeyboardGeometry(receipt.before, receipt.during);
    assert.ok(imeShown() && receipt.during.sendEnabled);
    receipt.stage = 'native-send-tap';
    tap(await waitFor(() => chromePoint({ name: 'Send' }), Boolean, 'Unique native Send target'));
    await waitFor(() => sent.length, (count) => count > 0, 'Native Send must invoke the fixture exactly once');
    assert.deepEqual(sent, [{ body: character, csrfPresent: true }]);
    receipt.requests = sent.length;
    receipt.trustedInput = await trustedInput.jsonValue();
    assert.equal(receipt.trustedInput.sendTouch, true);
    receipt.stage = 'recovery';
    if (imeShown()) adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await waitFor(imeShown, (shown) => !shown, 'Android IME must dismiss');
    await waitFor(() => draft.inputValue(), (value) => value === '', 'Draft must clear after successful Send');
    receipt.after = await waitFor(() => geometry(page), (sample) =>
      Math.abs(sample.visualHeight - receipt.before.visualHeight) <= 2 &&
      Math.abs(sample.layoutHeight - receipt.before.layoutHeight) <= 2, 'Viewport must recover after keyboard dismissal');
    assert.equal(page.url(), appOrigin + routePath);
    assert.equal(receipt.pageErrors, 0);
    assert.equal(receipt.unexpectedWritesBlocked, 0);
    assert.equal(sent.length, 1);
    receipt.stage = 'complete';
  } catch (error) {
    if (receipt.stage === 'chrome-devtools-http') {
      receipt.devTools.httpFailure = chromeDevToolsFetchCause(error);
      const state = readSocketState(1_000);
      receipt.devTools.guestSocketVisible = state === 'unreadable' ? null : state !== 'missing';
    }
    if (receipt.stage.startsWith('chrome-devtools-')) {
      try {
        receipt.devTools.firstRunMarkerVisible = chromeFirstRunVisible(hierarchy());
      } catch {
        // Keep the earlier failure if the bounded native hierarchy read is unavailable.
      }
    }
    throw error;
  } finally {
    try { await browser?.close(); } finally {
      try { adb('shell', 'rm', '-f', xmlPath); } finally {
        writeFileSync(receiptPath, JSON.stringify(receipt) + '\n');
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await run(process.argv.slice(2));
  } catch {
    // The structured, non-sensitive receipt records the stage of failure.
    process.exitCode = 1;
  }
}
