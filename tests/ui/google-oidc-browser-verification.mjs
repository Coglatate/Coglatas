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

async function run() {
  assert.ok(engine === 'chromium' || engine === 'webkit');
  assert.match(invite ?? '', /^[a-f0-9]{64}$/);
  assert.match(control ?? '', /^[A-F0-9]{64}$/);
  stage('launch');
  const browser = await (engine === 'chromium' ? chromium : webkit).launch({ headless: true });
  try {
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
