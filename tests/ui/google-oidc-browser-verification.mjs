import assert from 'node:assert/strict';
import { chromium, webkit } from '@playwright/test';

// Only the branch-local loopback fixture is eligible. Google navigation is
// intercepted in the isolated browser; no real provider traffic or credentials.
const origin = 'https://portal.example.test:18443';
const providerOrigin = 'https://accounts.google.com';
const engine = process.env.OIDC_BROWSER_ENGINE;
const invite = process.env.OIDC_BROWSER_INVITE;
const control = process.env.OIDC_BROWSER_CONTROL;
const callbackPath = '/api/auth/google/callback';
const realtimeMode = process.env.OIDC_BROWSER_REALTIME_MODE ?? 'none';
const tlsFixtureFingerprint = process.env.OIDC_BROWSER_TLS_FIXTURE_FINGERPRINT ?? '';

function stage(value) {
  process.stdout.write('stage:' + value + '\n');
}

function diagnostic(value) {
  process.stdout.write('diagnostic:' + value + '\n');
}

function observe(page) {
  const watched = new Map([
    ['/api/auth/google/start', 'start'],
    [callbackPath, 'callback'],
    ['/app/login', 'login']
  ]);
  page.on('response', response => {
    const url = new URL(response.url());
    const label = url.origin === origin ? watched.get(url.pathname) : undefined;
    if (label) diagnostic(label + '-http-' + response.status());
  });
  page.on('requestfailed', request => {
    const url = new URL(request.url());
    const label = url.origin === origin ? watched.get(url.pathname) : undefined;
    if (label) diagnostic(label + '-request-failed');
  });
  page.on('pageerror', () => diagnostic('page-error'));
}

async function csrf(context) {
  const response = await context.request.get(origin + '/api/security/csrf-token');
  assert.equal(response.status(), 200);
  const value = await response.json();
  assert.equal(value.headerName, 'X-CSRF-Token');
  assert.ok(typeof value.token === 'string' && value.token.length > 0);
  return { [value.headerName]: value.token };
}

async function createContext(browser) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true, // only the generated loopback fixture certificate
    serviceWorkers: 'block'
  });
  const errors = [];
  await context.route('**/*', async route => {
    try {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        await route.continue();
        return;
      }
      if (url.origin !== providerOrigin || url.pathname !== '/o/oauth2/v2/auth' ||
          !route.request().isNavigationRequest() || route.request().method() !== 'GET') {
        await route.abort('blockedbyclient');
        return;
      }

      diagnostic('provider-request');
      const cookies = await context.cookies(origin + callbackPath);
      diagnostic(cookies.some(cookie => cookie.name.startsWith('.AspNetCore.Correlation.'))
        ? 'correlation-cookie-present' : 'correlation-cookie-absent');
      diagnostic(cookies.some(cookie => cookie.name.startsWith('.AspNetCore.OpenIdConnect.Nonce.'))
        ? 'nonce-cookie-present' : 'nonce-cookie-absent');
      const single = name => {
        const values = url.searchParams.getAll(name);
        assert.equal(values.length, 1);
        assert.ok(values[0]);
        return values[0];
      };
      assert.equal(single('client_id'), 'synthetic-client');
      assert.equal(single('redirect_uri'), origin + callbackPath);
      assert.equal(single('response_type'), 'code');
      assert.equal(single('code_challenge_method'), 'S256');
      assert.deepEqual(single('scope').split(' ').sort(), ['email', 'openid', 'profile']);
      assert.ok(!url.href.includes(invite));
      const issued = await context.request.post(origin + '/host-test/provider-grant', {
        headers: { ...await csrf(context), 'X-Fixture-Control': control },
        data: { nonce: single('nonce'), challenge: single('code_challenge') }
      });
      diagnostic('grant-http-' + issued.status());
      assert.equal(issued.status(), 200);
      const value = await issued.json();
      assert.match(value.code, /^[a-f0-9]{32}$/);
      const callback = new URL(origin + callbackPath);
      callback.searchParams.set('code', value.code);
      callback.searchParams.set('state', single('state'));
      // Cross-origin redirect fulfillment failed in the WebKit interception
      // layer before any callback request. Render an inert synthetic consent
      // document and follow a real top-level link instead, in both engines.
      // The app's authorization URL, state, PKCE, browser cookie handling,
      // callback and canonical session issuance remain unchanged.
      const href = callback.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
        .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        headers: {
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        },
        body: '<!doctype html><html lang="en"><title>Synthetic provider fixture</title>' +
          '<body><a data-testid="synthetic-provider-continue" href="' + href +
          '">Continue test authorization</a></body></html>'
      });
      diagnostic('provider-fulfilled');
    } catch {
      diagnostic('provider-handler-failed');
      errors.push('provider-navigation');
      await route.abort('failed').catch(() => {});
    }
  });
  return { context, errors };
}

async function currentUser(context) {
  const response = await context.request.get(origin + '/api/auth/host-test');
  assert.equal(response.status(), 200);
  const value = await response.json();
  assert.match(value.userId, /^[0-9a-f-]{36}$/i);
  assert.match(value.sessionId, /^[0-9a-f-]{36}$/i);
  return value;
}

async function verifyCookie(context) {
  const cookies = await context.cookies(origin);
  const cookie = cookies.find(item => item.name === '.Coglatas.Auth');
  assert.ok(cookie?.httpOnly && cookie.secure);
  assert.ok(cookie.expires > Date.now() / 1000);
  assert.ok(cookie.expires <= Date.now() / 1000 + 3605);
}

async function authorize(page, button) {
  await page.getByTestId(button).click();
  const consent = page.getByTestId('synthetic-provider-continue');
  await consent.waitFor({ state: 'visible', timeout: 30000 });
  const url = new URL(page.url());
  assert.equal(url.origin, providerOrigin);
  assert.equal(url.pathname, '/o/oauth2/v2/auth');
  await consent.click();
}

async function success(page, button) {
  const landed = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === origin && url.pathname === '/api/auth/me' && response.status() === 200;
  }, { timeout: 30000 });
  await Promise.all([authorize(page, button), landed]);
}

async function observeChromiumWebSocket(context, page) {
  const session = await context.newCDPSession(page);
  const requests = new Set();
  session.on('Network.webSocketCreated', event => {
    const url = new URL(event.url);
    if (url.protocol === 'wss:' && url.host === new URL(origin).host && url.pathname === '/hubs/app') {
      requests.add(event.requestId);
      diagnostic('chromium-ws-created');
    }
  });
  session.on('Network.webSocketHandshakeResponseReceived', event => {
    if (!requests.has(event.requestId)) return;
    const status = event.response.status;
    if (Number.isInteger(status) && status >= 100 && status <= 599)
      diagnostic('chromium-ws-http-' + status);
  });
  session.on('Network.webSocketFrameError', event => {
    if (!requests.has(event.requestId)) return;
    // Classify the local error, never publish its URL, headers or full text.
    const error = event.errorMessage ?? '';
    const category = /ERR_CERT_|ERR_SSL_|certificate/i.test(error) ? 'certificate'
      : /ERR_CONNECTION_|ERR_PROXY_|ERR_TUNNEL_|ERR_NAME_NOT_RESOLVED/i.test(error) ? 'transport'
      : /ERR_BLOCKED_BY_CLIENT|ERR_ABORTED/i.test(error) ? 'intercepted'
      : /ERR_INVALID_ARGUMENT|ERR_INVALID_RESPONSE|ERR_HTTP2_PROTOCOL_ERROR/i.test(error) ? 'protocol'
      : /content security policy|violates.*directive/i.test(error) ? 'csp' : 'other';
    diagnostic('chromium-ws-' + category + '-error');
    const status = /Unexpected response code:\s*(\d{3})\b/i.exec(error);
    if (status && Number(status[1]) >= 100 && Number(status[1]) <= 599)
      diagnostic('chromium-ws-error-http-' + status[1]);
  });
  await session.send('Network.enable');
}

async function runRealtimeJourney(browser) {
  const fixture = await createContext(browser);
  try {
    const loginPage = await fixture.context.newPage();
    observe(loginPage);
    await loginPage.goto(origin + '/app/register/invite?token=' + encodeURIComponent(invite));
    await loginPage.getByTestId('invite-google').waitFor({ state: 'visible', timeout: 30000 });
    await loginPage.waitForURL(url => !url.searchParams.has('token'));
    await success(loginPage, 'invite-google');
    await currentUser(fixture.context);
    await verifyCookie(fixture.context);
    assert.deepEqual(fixture.errors, []);
    stage('realtime-authenticated');

    // Keep the production login flow, but isolate the locked SignalR browser
    // library from Angular's other realtime consumers. No direct hub bypass.
    // The Angular login completion can trigger another navigation after /me.
    // A distinct document in the same cookie context avoids racing that navigation.
    await loginPage.close();
    // The provider interception has completed. Chromium's transport should
    // now use its native network stack without Playwright HTTP interception.
    // Only the isolated fixture host is resolvable in this launch; the new
    // document has self-only script/connect CSP and no external resources.
    if (engine === 'chromium') {
      await fixture.context.unrouteAll({ behavior: 'wait' });
      diagnostic('chromium-http-interception-ended');
    }
    const page = await fixture.context.newPage();
    observe(page);
    if (engine === 'chromium') await observeChromiumWebSocket(fixture.context, page);
    stage('realtime-page-created');
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.origin !== origin) return;
      const label = new Map([
        ['/host-test/realtime-page', 'realtime-page'],
        ['/host-test/signalr.js', 'signalr-script'],
        ['/hubs/app/negotiate', 'negotiate']
      ]).get(url.pathname);
      if (label) diagnostic(label + '-http-' + response.status());
    });
    const response = await page.goto(origin + '/host-test/realtime-page', { waitUntil: 'domcontentloaded' });
    assert.equal(response?.status(), 200);
    assert.ok((await response.headerValue('content-security-policy'))?.includes("script-src 'self'"));
    stage('realtime-page-loaded');
    await page.waitForFunction(() => typeof globalThis.signalR?.HubConnectionBuilder === 'function', undefined, { timeout: 20000 });
    stage('realtime-library-loaded');

    const csrfHeaders = await csrf(fixture.context);
    stage('realtime-csrf-ready');
    // Await the connection result first, retaining an already registered socket
    // observer. A failed negotiation must not be hidden by a socket-event timeout.
    const socketObserved = page.waitForEvent('websocket', {
      predicate: socket => {
        const url = new URL(socket.url());
        return url.protocol === 'wss:' && url.host === new URL(origin).host && url.pathname === '/hubs/app';
      },
      timeout: 20000
    }).then(socket => ({ socket }), () => ({ socket: null }));
    const subscribed = await (async () => {
      return page.evaluate(async headers => {
        const signalR = globalThis.signalR;
        const state = { connection: null, events: [], closed: false };
        const connection = new signalR.HubConnectionBuilder()
          .withUrl('/hubs/app', {
            withCredentials: true,
            headers,
            transport: signalR.HttpTransportType.WebSockets
          })
          .configureLogging(signalR.LogLevel.None)
          .build();
        state.connection = connection;
        globalThis.fixtureRealtime = state;
        connection.on('DurableEvent', event => state.events.push(event.eventId));
        connection.onclose(() => { state.closed = true; });
        // Reconnection is deliberately not enabled in this physical transport
        // test. A server close must be observed before any client disposal.
        try {
          await connection.start();
        } catch (error) {
          // Only fixed categories leave the page; never the URL, headers or raw error.
          const message = typeof error?.message === 'string' ? error.message : '';
          const category = /negotiat/i.test(message) ? 'negotiate' : /websocket/i.test(message) ? 'websocket' : /handshake/i.test(message) ? 'handshake' : 'other';
          return { failure: 'start-' + category };
        }
        try {
          return await connection.invoke('SubscribeUser');
        } catch {
          return { failure: 'subscribe' };
        }
      }, csrfHeaders);
    })();
    if (subscribed?.failure) {
      const allowed = ['start-negotiate', 'start-websocket', 'start-handshake', 'start-other', 'subscribe'];
      if (allowed.includes(subscribed.failure)) diagnostic('realtime-' + subscribed.failure);
      assert.fail('Realtime connection or subscription failed');
    }
    stage('realtime-subscribe-returned');
    assert.deepEqual(subscribed, { allowed: true, code: 'Subscribed' });
    const { socket } = await socketObserved;
    assert.ok(socket, 'Expected an actual TLS WebSocket');
    assert.equal(socket.isClosed(), false);
    stage('realtime-connected');

    const postFixture = async path => {
      const result = await fixture.context.request.post(origin + path, {
        headers: { ...await csrf(fixture.context), 'X-Fixture-Control': control }
      });
      assert.equal(result.status(), 200);
      const value = await result.json();
      assert.match(value.eventId, /^[0-9a-f-]{36}$/i);
      return value;
    };
    const positive = await postFixture('/host-test/realtime-positive');
    assert.equal(positive.outcome, 'Delivered');
    await page.waitForFunction(id => globalThis.fixtureRealtime.events.includes(id), positive.eventId,
      { timeout: 20000 });
    assert.equal(socket.isClosed(), false);
    stage('realtime-positive');

    const denied = await postFixture('/host-test/realtime-revoke');
    assert.equal(denied.outcome, 'NoAuthorizedRecipient');
    // Check the retained physical socket before forcing another invocation.
    // This test does not require idle connections to close autonomously.
    assert.equal(socket.isClosed(), false);
    stage('realtime-revoked');
    const invalid = await page.evaluate(async () => {
      try {
        const value = await globalThis.fixtureRealtime.connection.invoke('SubscribeUser');
        return { allowed: value?.allowed === true };
      } catch {
        return { allowed: false };
      }
    });
    assert.equal(invalid.allowed, false);
    await page.waitForFunction(() => globalThis.fixtureRealtime.closed === true, undefined, { timeout: 20000 });
    if (!socket.isClosed()) await socket.waitForEvent('close', { timeout: 20000 });
    assert.equal(socket.isClosed(), true);
    const events = await page.evaluate(() => globalThis.fixtureRealtime.events);
    assert.deepEqual(events, [positive.eventId]);
    assert.ok(!events.includes(denied.eventId));
    assert.equal((await fixture.context.request.get(origin + '/api/auth/host-test')).status(), 401);
    assert.deepEqual(fixture.errors, []);
    stage('realtime-closed');
  } finally {
    await fixture.context.close();
  }
}

async function runAngularRealtimeJourney(browser) {
  const fixture = await createContext(browser);
  try {
    const loginPage = await fixture.context.newPage();
    observe(loginPage);
    await loginPage.goto(origin + '/app/register/invite?token=' + encodeURIComponent(invite));
    await loginPage.getByTestId('invite-google').waitFor({ state: 'visible', timeout: 30000 });
    await loginPage.waitForURL(url => !url.searchParams.has('token'));
    await success(loginPage, 'invite-google');
    await currentUser(fixture.context);
    await verifyCookie(fixture.context);
    assert.deepEqual(fixture.errors, []);
    await loginPage.close();
    stage('realtime-authenticated');

    if (engine === 'chromium') {
      await fixture.context.unrouteAll({ behavior: 'wait' });
      diagnostic('chromium-http-interception-ended');
    }
    const enabled = await fixture.context.request.post(origin + '/host-test/realtime-facade-enable', {
      headers: { ...await csrf(fixture.context), 'X-Fixture-Control': control }
    });
    assert.equal(enabled.status(), 204);

    const page = await fixture.context.newPage();
    observe(page);
    if (engine === 'chromium') await observeChromiumWebSocket(fixture.context, page);
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.origin !== origin) return;
      const label = new Map([
        ['/hubs/app/negotiate', 'negotiate'],
        ['/api/auth/status', 'facade-status'],
        ['/api/tenants/current', 'facade-tenant']
      ]).get(url.pathname);
      if (label) diagnostic(label + '-http-' + response.status());
    });
    const socketObserved = page.waitForEvent('websocket', {
      predicate: socket => {
        const url = new URL(socket.url());
        return url.protocol === 'wss:' && url.host === new URL(origin).host && url.pathname === '/hubs/app';
      },
      timeout: 30000
    }).then(socket => ({ socket }), () => ({ socket: null }));
    const loaded = await page.goto(origin + '/app/host-test-realtime');
    assert.equal(loaded?.status(), 200);
    const probe = page.getByTestId('oidc-realtime-facade-probe');
    await probe.waitFor({ state: 'visible', timeout: 30000 });
    stage('facade-page-loaded');

    const waitForProbe = expected => page.waitForFunction(values => {
      const element = document.querySelector('[data-testid="oidc-realtime-facade-probe"]');
      return element !== null && Object.entries(values).every(([key, value]) =>
        element.getAttribute('data-' + key) === String(value));
    }, expected, { timeout: 45000 });
    await waitForProbe({
      authenticated: true, 'has-user': true, 'has-tenant': true,
      state: 'Connected', 'event-count': 0, projection: false
    });
    const { socket } = await socketObserved;
    assert.ok(socket, 'Actual TLS WebSocket required');
    assert.equal(socket.isClosed(), false);
    // An abrupt server-side transport abort can emit socketerror before close.
    // Observe the actual close independently; a socketerror is not a close.
    let physicalCloseObserved = socket.isClosed();
    socket.on('close', () => { physicalCloseObserved = true; });
    socket.on('socketerror', () => diagnostic('facade-socket-error-observed'));
    const beforeClears = Number(await probe.getAttribute('data-session-clears'));
    assert.ok(Number.isInteger(beforeClears) && beforeClears >= 0);
    stage('facade-connected');

    const postFixture = async path => {
      const response = await fixture.context.request.post(origin + path, {
        headers: { ...await csrf(fixture.context), 'X-Fixture-Control': control }
      });
      assert.equal(response.status(), 200);
      const value = await response.json();
      assert.match(value.eventId, /^[0-9a-f-]{36}$/i);
      return value;
    };
    const positive = await postFixture('/host-test/realtime-positive');
    assert.equal(positive.outcome, 'Delivered');
    await waitForProbe({ authenticated: true, state: 'Connected', 'event-count': 1, projection: true });
    assert.equal(socket.isClosed(), false);
    stage('facade-positive');

    // Observe the actual product client's canonical session status request.
    // Never call the facade directly or disable its automatic reconnect policy.
    const statusObserved = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.origin === origin && url.pathname === '/api/auth/status' &&
        response.request().method() === 'GET';
    }, { timeout: 45000 }).then(response => response, () => null);
    if (realtimeMode.startsWith('autonomous-')) {
      const response = await fixture.context.request.post(origin + '/host-test/realtime-autonomous-invalidate', {
        headers: { ...await csrf(fixture.context), 'X-Fixture-Control': control }
      });
      assert.equal(response.status(), 204);
    } else {
      const denied = await postFixture('/host-test/realtime-revoke');
      assert.equal(denied.outcome, 'NoAuthorizedRecipient');
    }
    stage('facade-revoked');
    const closeDeadline = Date.now() + 30000;
    while (!physicalCloseObserved && !socket.isClosed() && Date.now() < closeDeadline)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(socket.isClosed(), true, 'Physical socket closure required');
    stage('facade-socket-closed');

    const statusResponse = await statusObserved;
    assert.ok(statusResponse, 'Canonical session status request required');
    stage('facade-status-response');
    if (statusResponse.status() === 200) {
      const value = await statusResponse.json();
      assert.equal(value.isAuthenticated, false);
    } else {
      assert.ok([401, 403].includes(statusResponse.status()));
    }
    stage('facade-status-observed');
    await waitForProbe({
      authenticated: false, 'has-user': false, 'has-tenant': false,
      state: 'Degraded', 'event-count': 1, projection: false
    });
    const afterClears = Number(await probe.getAttribute('data-session-clears'));
    assert.ok(afterClears > beforeClears);
    assert.equal((await fixture.context.request.get(origin + '/api/auth/host-test')).status(), 401);
    assert.deepEqual(fixture.errors, []);
    stage('facade-cleared');
  } finally {
    await fixture.context.close();
  }
}

async function run() {
  assert.ok(engine === 'chromium' || engine === 'webkit');
  assert.match(invite ?? '', /^[a-f0-9]{64}$/);
  assert.match(control ?? '', /^[A-F0-9]{64}$/);
  stage('launch');
  const launchOptions = { headless: true };
  if (engine === 'chromium' && realtimeMode !== 'none') {
    // Chromium's navigation certificate exception need not cover WSS. Only
    // the randomly generated loopback fixture key is eligible for this test
    // process. No global certificate-error flag or production change.
    assert.match(tlsFixtureFingerprint, /^[A-Za-z0-9+/]{43}=$/);
    assert.equal(Buffer.from(tlsFixtureFingerprint, 'base64').length, 32);
    launchOptions.args = [
      '--ignore-certificate-errors-spki-list=' + tlsFixtureFingerprint,
      '--no-proxy-server',
      '--host-resolver-rules=MAP portal.example.test 127.0.0.1, MAP accounts.google.com 127.0.0.1, MAP * ~NOTFOUND'
    ];
  } else {
    assert.equal(tlsFixtureFingerprint, '');
  }
  const browser = await (engine === 'chromium' ? chromium : webkit).launch(launchOptions);
  try {
    assert.ok(['none', 'expiry', 'revision', 'facade-expiry', 'facade-revision', 'autonomous-expiry', 'autonomous-revision'].includes(realtimeMode));
    if (realtimeMode !== 'none') {
      if (realtimeMode.startsWith('facade-') || realtimeMode.startsWith('autonomous-')) await runAngularRealtimeJourney(browser);
      else await runRealtimeJourney(browser);
      stage('complete');
      return;
    }
    stage('no-invite');
    const first = await createContext(browser);
    let firstUser;
    try {
      const page = await first.context.newPage();
      observe(page);
      stage('no-invite-page-created');
      const login = await page.goto(origin + '/app/login');
      assert.equal(login?.status(), 200);
      stage('no-invite-login-loaded');
      assert.ok((await login.headerValue('content-security-policy'))?.includes("form-action 'self'"));
      stage('no-invite-csp-verified');
      await authorize(page, 'login-google');
      stage('no-invite-button-clicked');
      await page.getByTestId('login-google-error').waitFor({ state: 'visible', timeout: 30000 });
      stage('no-invite-generic-error');
      assert.equal((await first.context.request.get(origin + '/api/auth/host-test')).status(), 401);
      stage('no-invite-anonymous-confirmed');
      assert.deepEqual(first.errors, []);

      stage('invite');
      await page.goto(origin + '/app/register/invite?token=' + encodeURIComponent(invite));
      await page.getByTestId('invite-google').waitFor({ state: 'visible', timeout: 30000 });
      await page.waitForURL(url => !url.searchParams.has('token'));
      assert.ok(!(await page.locator('body').innerText()).includes(invite));
      await success(page, 'invite-google');
      firstUser = await currentUser(first.context);
      await verifyCookie(first.context);
      assert.deepEqual(first.errors, []);

      stage('logout');
      const logout = await first.context.request.post(origin + '/api/auth/logout', {
        headers: await csrf(first.context)
      });
      assert.equal(logout.status(), 200);
      assert.equal((await first.context.request.get(origin + '/api/auth/host-test')).status(), 401);
    } finally {
      await first.context.close();
    }

    stage('returning');
    const second = await createContext(browser);
    try {
      const page = await second.context.newPage();
      observe(page);
      await page.goto(origin + '/app/login');
      await success(page, 'login-google');
      const returning = await currentUser(second.context);
      assert.equal(returning.userId, firstUser.userId);
      assert.notEqual(returning.sessionId, firstUser.sessionId);
      await verifyCookie(second.context);
      assert.deepEqual(second.errors, []);
    } finally {
      await second.context.close();
    }
    stage('complete');
  } finally {
    await browser.close();
  }
}

try {
  await run();
} catch (error) {
  // Emit only fixed categories, never raw messages, stack traces or URLs.
  diagnostic(error?.name === 'TimeoutError' ? 'error-timeout' :
    error?.name === 'AssertionError' ? 'error-assertion' : 'error-other');
  process.exitCode = 1;
}
