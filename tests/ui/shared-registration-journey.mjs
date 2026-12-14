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

function observe(page, method, path) {
  return page.waitForResponse(response => response.request().method() === method &&
    new URL(response.url()).pathname === path);
}

async function createOwnSurvey(page, workspaceId) {
  const catalogue = '/app/workspaces/' + workspaceId + '/survey-forms';
  const forms = '/api/v1/core/forms';
  const title = 'Synthetic own survey ' + randomUUID();
  const question = 'Feedback for ' + title;
  await page.goto(catalogue + '/new', { waitUntil: 'domcontentloaded' });
  await page.getByRole('textbox', { name: 'Survey title', exact: true }).fill(title);
  const create = observe(page, 'POST', forms);
  await page.getByRole('button', { name: 'Create survey draft', exact: true }).click();
  const created = await create;
  requireStatus(created, 201, 'own survey creation');
  const id = requiredString((await readJson(created, 'own survey creation')).data, 'id', 'own survey creation');
  await page.waitForURL(url => url.pathname === catalogue + '/' + id + '/edit');

  const form = forms + '/' + id;
  const editor = page.locator('app-aq-workspace-draft-editor');
  await editor.getByRole('button', { name: 'Add text question', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Question 1', exact: true }).fill(question);
  await expect.poll(async () => {
    const draft = await page.request.get(form + '/question-draft');
    requireStatus(draft, 200, 'own question draft read');
    return (await readJson(draft, 'own question draft read')).data.questions?.[0]?.field?.label;
  }).toBe(question);
  await editor.getByRole('button', { name: 'Review first publication', exact: true }).click();
  const publish = observe(page, 'POST', form + '/versions');
  await editor.getByRole('button', { name: 'Publish saved questions', exact: true }).click();
  const published = await publish;
  requireStatus(published, 201, 'own question version publication');
  const version = requiredString((await readJson(published, 'own question version publication')).data,
    'id', 'own question version publication');

  const distribution = page.locator('app-aq-workspace-publication');
  await distribution.getByRole('combobox', { name: 'Saved question versions' }).selectOption(version);
  await distribution.getByRole('button', { name: 'Review selected version', exact: true }).click();
  const activate = observe(page, 'PUT', form + '/workspace-publication');
  await distribution.getByRole('button', { name: 'Confirm publication', exact: true }).click();
  requireStatus(await activate, 200, 'own survey activation');
  await distribution.getByRole('button', { name: 'Issue response link', exact: true }).click();
  const issue = observe(page, 'POST', form + '/workspace-publication/public-code/rotate');
  await distribution.getByRole('button', { name: 'Confirm link issuance', exact: true }).click();
  const issued = await issue;
  requireStatus(issued, 200, 'own survey response link');
  const code = requiredString((await readJson(issued, 'own survey response link')).data, 'entryRef', 'own survey response link');
  const path = '/app/aq/surveys/' + code;
  const share = distribution.locator('app-aq-qr-share input[readonly]');
  await expect.poll(() => share.inputValue()).toBe(new URL(path, page.url()).href);
  return { id, form, path, question };
}

async function answerOwnSurvey(browser, options, survey) {
  const respondent = await browser.newContext(options);
  try {
    await respondent.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
    const page = await respondent.newPage();
    await page.goto(survey.path, { waitUntil: 'domcontentloaded' });
    await page.getByRole('textbox', { name: survey.question }).fill('Synthetic survey answer');
    const submit = observe(page, 'POST', survey.path.replace('/app/aq', '/api/v1/public') + '/submissions');
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    requireStatus(await submit, 201, 'public response to own survey');
  } finally {
    await respondent.close();
  }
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
      const authoring = panel.getByRole('checkbox', { name: 'Allow new members to create and publish their own surveys' });
      await expect(authoring).not.toBeChecked();
      await authoring.check();
      const issuance = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === path);
      await save.click();
      const issued = await issuance;
      requireStatus(issued, 201, 'shared browser issuance');
      const data = (await readJson(issued, 'shared browser issuance')).data;
      if (data.link.enableOwnSurveyAuthoring !== true) throw new Error('Own survey policy was not persisted.');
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
      const surveys = [];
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
            phase = 'workspace-survey-authoring';
            onPhase(profile.name, phase);
            const survey = await createOwnSurvey(landing, workspaceId);
            for (const other of surveys) {
              requireStatus(await guest.request.get(other.form + '/workspace-publication'), 404, 'unowned publication');
              requireStatus(await guest.request.get(other.form + '/workspace-publication/response-catalogue'), 404, 'unowned responses');
            }
            phase = 'workspace-survey-response';
            onPhase(profile.name, phase);
            await answerOwnSurvey(browser, options, survey);
            const ownResponses = await guest.request.get(survey.form + '/workspace-publication/response-catalogue');
            requireStatus(ownResponses, 200, 'own responses');
            if ((await readJson(ownResponses, 'own responses')).data.total !== 1)
              throw new Error('Own response was not available to its author.');
            surveys.push(survey);
            phase = 'separate-browser-registrations';
            onPhase(profile.name, phase);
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
      if (surveys.length !== 2 || surveys[0].id === surveys[1].id) throw new Error('Separate authored surveys were not established.');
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
      await expect(authoring).toBeChecked();
      await authoring.uncheck();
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
          stored.enableOwnSurveyAuthoring !== false ||
          JSON.stringify(metadata).includes(token) || stored.share || stored.tokenHash)
        throw new Error('Persisted registration count or metadata privacy mismatch.');
      cases.push({ name: 'shared-' + profile.name + '-journey', distinctRegisteredUsers: 2,
        fullLinkDenied: true, settingsChanged: true, revokedLinkDenied: true,
        metadataPrivacyVerified: true, qrVerified: !!data.share, actionDisablementVerified: true,
        ownSurveysPublishedAndAnswered: true, otherAuthorDenied: true });
      await manager.close();
    } catch {
      throw new Error('Shared registration browser journey failed in ' + profile.name + ' at ' + phase + '.');
    } finally {
      await browser.close();
    }
  }
  return cases;
}

