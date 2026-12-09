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
      assert.equal(issued.status(), 200);
      const value = await issued.json();
      assert.match(value.code, /^[a-f0-9]{32}$/);
      const callback = new URL(origin + callbackPath);
      callback.searchParams.set('code', value.code);
      callback.searchParams.set('state', single('state'));
      await route.fulfill({ status: 302, headers: {
        location: callback.href, 'cache-control': 'no-store'
      } });
    } catch {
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

async function success(page, button) {
  const landed = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === origin && url.pathname === '/api/auth/me' && response.status() === 200;
  }, { timeout: 30000 });
  await page.getByTestId(button).click();
  await landed;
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
      const login = await page.goto(origin + '/app/login');
      assert.equal(login?.status(), 200);
      assert.ok((await login.headerValue('content-security-policy'))?.includes("form-action 'self'"));
      await page.getByTestId('login-google').click();
      await page.getByTestId('login-google-error').waitFor({ state: 'visible', timeout: 30000 });
      assert.equal((await first.context.request.get(origin + '/api/auth/host-test')).status(), 401);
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
} catch {
  // No raw exception messages, URLs, authorization state, tokens or traces.
  process.exitCode = 1;
}
