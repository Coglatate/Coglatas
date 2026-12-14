import { randomUUID } from 'node:crypto';
import { chromium, expect, webkit } from '@playwright/test';

function requireStatus(response, expected, label) {
  if (response.status() !== expected) throw new Error(label + ' returned an unexpected HTTP status.');
}
function requiredString(value, key, label) {
  if (typeof value?.[key] !== 'string' || !value[key]) throw new Error(label + ' omitted a required field.');
  return value[key];
}
async function readJson(response, label) {
  try { return await response.json(); }
  catch { throw new Error(label + ' did not return JSON.'); }
}

// Use the same issued URL in separate real browser contexts, not a mocked registration endpoint.
// Never persist storage state, traces, screenshots, token-bearing URLs or credentials.
export async function verifySharedRegistrationBrowser({ api, workspaceId, baseURL, inviteePassword, onPhase = () => {} }) {
  const cases = [];
  const storageState = await api.storageState();
  const path = '/api/workspaces/' + encodeURIComponent(workspaceId) + '/registration-links';
  const registerPath = '/api/auth/register-by-shared-link';
  for (const profile of [
    { name: 'chromium-desktop', engine: chromium, viewport: { width: 1280, height: 900 } },
    { name: 'webkit-narrow', engine: webkit, viewport: { width: 390, height: 844 } }
  ]) {
    const browser = await profile.engine.launch();
    let phase = 'manager';
    onPhase(profile.name, phase);
    try {
      const options = { baseURL, viewport: profile.viewport, extraHTTPHeaders: { 'X-Tenant-Slug': 'default' } };
      const manager = await browser.newContext({ ...options, storageState });
      await manager.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
      const page = await manager.newPage();
      page.setDefaultTimeout(30_000);
      await page.goto('/app/workspaces/' + workspaceId + '/members', { waitUntil: 'domcontentloaded' });
      const open = page.getByTestId('shared-registration-open');
      await expect(open).toBeEnabled({ timeout: 30_000 });
      await open.click();
      const panel = page.getByTestId('shared-registration-links');
      const save = panel.getByTestId('shared-registration-save');
      await expect(save).toBeEnabled();
      await panel.locator('input[name="limit"]').fill('2');
      await panel.locator('input[name="days"]').fill('7');
      const issuance = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === path);
      await save.click();
      const issued = await issuance;
      requireStatus(issued, 201, 'shared browser issuance');
      const data = (await readJson(issued, 'shared browser issuance')).data;
      const linkId = requiredString(data.link, 'linkId', 'shared issuance');
      const token = requiredString(data, 'token', 'shared issuance');
      if (!/^[0-9a-f]{64}$/u.test(token)) throw new Error('Noncanonical shared credential.');
      const urlInput = panel.getByTestId('shared-registration-url');
      await expect(urlInput).toBeVisible();
      const sharedUrl = await urlInput.inputValue();
      const parsed = new URL(sharedUrl);
      if (parsed.origin !== new URL(baseURL).origin || parsed.pathname !== '/app/register/invite' ||
          parsed.search || parsed.hash !== '#shared=' + token)
        throw new Error('Invalid shared URL projection.');
      if (data.share) {
        if (data.share.url !== sharedUrl) throw new Error('QR and shared URL differ.');
        const image = panel.getByTestId('shared-registration-qr');
        await expect(image).toBeVisible();
        await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
      } else if (['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
        throw new Error('Approved loopback issuance lacked QR material.');
      }

      phase = 'separate-browser-registrations';
      onPhase(profile.name, phase);
      const userIds = [];
      async function register(email, expected) {
        const guest = await browser.newContext(options);
        try {
          await guest.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
          const landing = await guest.newPage();
          landing.setDefaultTimeout(30_000);
          await landing.goto(sharedUrl, { waitUntil: 'domcontentloaded' });
          await expect(landing.getByTestId('shared-registration-page')).toBeVisible();
          await expect.poll(() => new URL(landing.url()).hash === '' && new URL(landing.url()).search === '').toBe(true);
          const form = landing.getByTestId('shared-registration-form');
          await expect(form).toBeVisible();
          await form.locator('input[name="displayName"]').fill('Synthetic shared participant');
          await form.locator('input[name="email"]').fill(email);
          await form.locator('input[name="password"]').fill(inviteePassword);
          await form.locator('input[name="passwordAgain"]').fill(inviteePassword);
          const response = landing.waitForResponse(result => result.request().method() === 'POST' &&
            new URL(result.url()).pathname === registerPath);
          await landing.getByTestId('shared-registration-submit').click();
          const accepted = await response;
          requireStatus(accepted, expected, 'shared browser registration');
          if (expected === 200) {
            await landing.waitForURL(url => url.pathname === '/app/workspaces', { timeout: 30_000 });
            const me = await guest.request.get('/api/auth/me');
            requireStatus(me, 200, 'shared browser current session');
            const user = await readJson(me, 'shared current session');
            if (user.email !== email || !user.workspaces.some(item => item.id === workspaceId))
              throw new Error('Shared browser membership/session mismatch.');
            userIds.push(requiredString(user, 'userId', 'shared browser current session'));
          } else {
            await expect(landing.getByRole('alert')).toBeVisible();
            const me = await guest.request.get('/api/auth/me');
            requireStatus(me, 401, 'denied shared registration remains anonymous');
          }
        } finally {
          await guest.close();
        }
      }

      await register('mbj02-shared-' + randomUUID() + '@example.test', 200);
      await register('mbj02-shared-' + randomUUID() + '@example.test', 200);
      if (userIds.length !== 2 || userIds[0] === userIds[1]) throw new Error('Separate user identities were not established.');
      await register('mbj02-shared-' + randomUUID() + '@example.test', 404);

      phase = 'manager-settings';
      onPhase(profile.name, phase);
      await panel.getByTestId('shared-registration-dismiss').click();
      await expect(urlInput).toHaveCount(0);
      await expect(panel.getByTestId('shared-registration-qr')).toHaveCount(0);
      const row = panel.getByTestId('shared-registration-row-' + linkId);
      await expect(row).toContainText('Registered: 2 / 2');
      await row.getByTestId('shared-registration-edit').click();
      await expect(row.getByTestId('shared-registration-edit')).toBeDisabled();
      await expect(row.getByTestId('shared-registration-revoke')).toBeDisabled();
      await panel.locator('input[name="limit"]').fill('3');
      await panel.locator('input[name="days"]').fill('10');
      const update = page.waitForResponse(response => response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname === path + '/' + linkId);
      await save.click();
      requireStatus(await update, 200, 'shared browser settings');
      await expect(row).toContainText('Registered: 2 / 3');
      await row.getByTestId('shared-registration-revoke').click();
      const revocation = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === path + '/' + linkId + '/revoke');
      await panel.getByTestId('shared-registration-confirm-revoke').click();
      requireStatus(await revocation, 200, 'shared browser revocation');
      await expect(row).toContainText('Revoked');
      await expect(row.getByTestId('shared-registration-edit')).toBeDisabled();
      await expect(row.getByTestId('shared-registration-revoke')).toBeDisabled();
      await register('mbj02-shared-' + randomUUID() + '@example.test', 404);

      const listing = await api.get(path + '?page=1&pageSize=25');
      requireStatus(listing, 200, 'shared registration metadata');
      const metadata = await readJson(listing, 'shared registration metadata');
      const stored = metadata.data.items.find(item => item.linkId === linkId);
      if (!stored || stored.registrationCount !== 2 || stored.registrationLimit !== 3 || !stored.revokedAtUtc ||
          JSON.stringify(metadata).includes(token) || stored.share || stored.tokenHash)
        throw new Error('Persisted registration count or metadata privacy mismatch.');
      cases.push({ name: 'shared-' + profile.name + '-journey', distinctRegisteredUsers: 2,
        fullLinkDenied: true, settingsChanged: true, revokedLinkDenied: true,
        metadataPrivacyVerified: true, qrVerified: !!data.share, actionDisablementVerified: true });
      await manager.close();
    } catch {
      throw new Error('Shared registration browser journey failed in ' + profile.name + ' at ' + phase + '.');
    } finally {
      await browser.close();
    }
  }
  return cases;
}

