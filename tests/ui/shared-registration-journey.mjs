import { randomUUID } from 'node:crypto';
import { chromium, expect, webkit } from '@playwright/test';
import { dismissButtonFailurePhase, isSharePanelFailurePhase, observeDismissClick, observeHostDetach, observeManagerIssue, observeTemplateSave, validShareAccessEvidence } from './shared-registration-browser-evidence.mjs';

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

async function fixtureHeaders(api) {
  const csrf = await api.get('/api/security/csrf-token');
  requireStatus(csrf, 200, 'default-template fixture CSRF');
  const credential = await readJson(csrf, 'default-template fixture CSRF');
  return { [requiredString(credential, 'headerName', 'default-template fixture CSRF')]:
    requiredString(credential, 'token', 'default-template fixture CSRF') };
}

async function grantTemplateManager(api, workspaceId) {
  const headers = await fixtureHeaders(api);
  const current = await api.get('/api/auth/me');
  requireStatus(current, 200, 'default-template fixture manager');
  const subjectUserId = requiredString(await readJson(current, 'default-template fixture manager'),
    'userId', 'default-template fixture manager');
  for (const capabilityKey of ['survey.manage', 'survey.questions.edit']) {
    const grant = await api.post('/api/tenant/capability-grants', {
      data: { subjectUserId, capabilityKey, scopeType: 1, scopeId: workspaceId }, headers
    });
    requireStatus(grant, 200, 'default-template fixture manager authority');
  }
}

async function seedSharedLearnerTemplate(page, workspaceId, checkpoint) {
  const api = page.request;
  const forms = '/api/v1/core/forms';
  const headers = await fixtureHeaders(api);
  const owner = { scopeType: 'workspace', scopeId: workspaceId };
  const suffix = randomUUID();
  const title = 'Synthetic school template ' + suffix;
  const question = 'School template question ' + suffix;
  checkpoint('workspace-template-source-draft');
  const source = await api.post(forms, { data: { owner, purpose: 'survey', title, skipDefaultTemplate: true }, headers });
  requireStatus(source, 201, 'default-template source draft');
  const sourceForm = (await readJson(source, 'default-template source draft')).data;
  const formId = requiredString(sourceForm, 'id', 'default-template source draft');
  checkpoint('workspace-template-source-publish');
  const published = await api.post(forms + '/' + formId + '/versions', {
    data: { expectedVersionNo: sourceForm.versionNo, action: 'publish',
      fields: [{ fieldKey: 'school-source-question', label: question, type: 'text', required: true }] }, headers
  });
  requireStatus(published, 201, 'default-template source publication');
  const formVersionId = requiredString((await readJson(published, 'default-template source publication')).data,
    'id', 'default-template source publication');
  checkpoint('workspace-template-library-publish');
  const library = await api.post('/api/v1/core/survey-templates', {
    data: { expectedRevision: 0, source: { formId, versionId: formVersionId }, title, owner }, headers
  });
  requireStatus(library, 201, 'default-template library publication');
  const template = (await readJson(library, 'default-template library publication')).data;
  return { question, id: requiredString(template, 'id', 'default-template publication'),
    versionId: requiredString(template, 'versionId', 'default-template publication') };
}

async function configureSharedLearnerDefault(page, workspaceId, mode, template, checkpoint, hostDetach) {
  const policy = '/api/v1/core/forms/survey-template-defaults/workspace/' + workspaceId;
  for (let attempt = 0; attempt < 3; attempt++) {
    let dispatched = false;
    const observation = observeTemplateSave(page, {
      path: policy, workspaceId, hostDetachReported: hostDetach?.reported,
      onDispatch() {
        dispatched = true;
        checkpoint('workspace-default-template-save-dispatched');
      },
      onTransportFailure(kind, templateSaveAbortEvidence) {
        if (dispatched) checkpoint('workspace-default-template-save-request-failed', kind, { templateSaveAbortEvidence });
      },
    });
    try {
      await saveSharedLearnerDefault(page, policy, workspaceId, mode, template, checkpoint, hostDetach);
      return;
    } catch (error) {
      // Reauthorization can clear the editor's settings or template selection independently.
      // Start over with a fresh read only if a save never reached the network.
      if (dispatched || attempt === 2) throw error;
    } finally {
      observation.stop();
    }
  }
}

async function saveSharedLearnerDefault(page, policy, workspaceId, mode, template, checkpoint, hostDetach) {
  checkpoint('workspace-default-template-open');
  await page.goto('/app/workspaces/' + workspaceId + '/survey-templates', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('link', { name: 'Browse templates', exact: true })).toBeVisible({ timeout: 30_000 });
  const workspaceLibrary = page.getByRole('button', { name: 'Workspace', exact: true });
  await workspaceLibrary.click();
  await expect(workspaceLibrary).toHaveAttribute('aria-pressed', 'true');
  checkpoint('workspace-default-template-read');
  const [loaded] = await Promise.all([observe(page, 'GET', policy),
    page.getByRole('button', { name: 'Default survey template settings', exact: true }).click()]);
  requireStatus(loaded, 200, 'workspace default-template settings read');
  const settings = page.getByRole('region', { name: 'Default survey template', exact: true });
  checkpoint('workspace-default-template-mode');
  await settings.getByLabel('Application mode').selectOption({ label: mode });
  if (template) {
    checkpoint('workspace-default-template-select');
    const replace = settings.getByRole('button', { name: 'Change template version', exact: true });
    if (await replace.isVisible()) await replace.click();
    await settings.getByLabel('Library template').selectOption(template.id);
    checkpoint('workspace-default-template-version');
    await settings.getByLabel('Published template version').selectOption(template.versionId);
  }
  checkpoint('workspace-default-template-save-enabled');
  const save = settings.getByRole('button', { name: 'Save default template', exact: true });
  await expect(save).toBeEnabled({ timeout: 15_000 });
  checkpoint('workspace-default-template-save-actionability');
  await hostDetach?.arm();
  await save.click({ trial: true });
  checkpoint('workspace-default-template-save-command');
  const [saved] = await Promise.all([observe(page, 'PUT', policy), save.click({ timeout: 10_000 })]);
  checkpoint('workspace-default-template-receipt');
  requireStatus(saved, 200, 'workspace default-template settings');
  const settingsReceipt = (await readJson(saved, 'workspace default-template settings')).data;
  if (settingsReceipt.mode !== mode.toLowerCase() ||
      (template && (settingsReceipt.templateId !== template.id || settingsReceipt.templateVersionId !== template.versionId)))
    throw new Error('Default-template settings did not persist the selected policy.');
}

async function createOwnSurvey(page, workspaceId, template) {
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
  const questionInput = editor.getByRole('textbox', { name: 'Question 1', exact: true });
  await expect(questionInput).toHaveValue(template.question);
  const seededDraft = await page.request.get(form + '/question-draft');
  requireStatus(seededDraft, 200, 'own question draft template materialization');
  const seeded = (await readJson(seededDraft, 'own question draft template materialization')).data.questions;
  if (seeded.length !== 1 || seeded[0].field.label !== template.question ||
      seeded[0].field.fieldKey === 'school-source-question' || seeded[0].field.required !== true)
    throw new Error('Expected an independent initialized template draft.');
  await questionInput.fill(question);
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
async function issueFromMembers(page, open, panel, path, checkpoint, observation, hostDetach) {
  const save = panel.getByTestId('shared-registration-save');
  for (let attempt = 0; attempt < 3; attempt++) {
    let failedOperation;
    try {
      checkpoint('manager-open');
      await expect(open).toBeEnabled({ timeout: 30_000 });
      await open.click();
      checkpoint('manager-configure');
      await expect(save).toBeEnabled();
      await expect(panel.locator('input[name="limit"]')).toHaveValue('150');
      await expect(panel.locator('input[name="days"]')).toHaveValue('7');
      await panel.locator('input[name="limit"]').fill('3');
      const authoring = panel.getByRole('checkbox', { name: 'Allow new members to create and publish their own surveys' });
      await expect(authoring).not.toBeChecked();
      await authoring.check();
      checkpoint('manager-issue-actionability');
      await hostDetach?.arm();
      await save.click({ trial: true, timeout: 5_000 });
      checkpoint('manager-issue-command');
      const [issued] = await Promise.all([
        observe(page, 'POST', path).catch(error => {
          failedOperation ??= 'response';
          throw error;
        }),
        save.click({ timeout: 5_000 }).catch(error => {
          failedOperation ??= 'click';
          throw error;
        }),
      ]);
      return issued;
    } catch (error) {
      // The manager panel can close during session reauthorization. Never repeat an issued POST.
      const failurePhase = observation.failurePhase();
      if (failurePhase === 'manager-issue-transport-failed')
        checkpoint(failurePhase, observation.failureKind(), { issueAbortEvidence: observation.abortEvidence() });
      else if (failurePhase && failedOperation === 'click') checkpoint('manager-issue-dispatched-click');
      else if (failurePhase === 'manager-issue-dispatched' && failedOperation === 'response') {
        checkpoint('manager-issue-dispatched-response');
      } else if (failurePhase) checkpoint(failurePhase);
      if (failurePhase || attempt === 2 || !(await open.isVisible())) throw error;
    }
  }
}

export async function verifySharedRegistrationBrowser({ api, workspaceId, baseURL, inviteePassword, onPhase = () => {} }) {
  const cases = [];
  onPhase(null, 'workspace-template-manager-grants');
  await grantTemplateManager(api, workspaceId);
  const storageState = await api.storageState();
  const path = '/api/workspaces/' + encodeURIComponent(workspaceId) + '/registration-links';
  const registerPath = '/api/auth/register-by-shared-link';
  for (const profile of [
    { name: 'chromium-desktop', engine: chromium, viewport: { width: 1280, height: 900 } },
    { name: 'webkit-narrow', engine: webkit, viewport: { width: 390, height: 844 } }
  ]) {
    const browser = await profile.engine.launch();
    let phase = 'manager';
    let hostDetach;
    let observation;
    let dismissEvidence;
    onPhase(profile.name, phase);
    const checkpoint = (next, transportFailure, diagnostics) => {
      phase = next;
      onPhase(profile.name, phase, transportFailure, diagnostics);
    };
    try {
      const options = { baseURL, viewport: profile.viewport, extraHTTPHeaders: { 'X-Tenant-Slug': 'default' } };
      const manager = await browser.newContext({ ...options, storageState });
      await manager.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
      const page = await manager.newPage();
      page.setDefaultTimeout(30_000);
      checkpoint('workspace-template-source-csrf');
      const template = await seedSharedLearnerTemplate(page, workspaceId, checkpoint);
      const templateHostDetach = await observeHostDetach(page, 'app-aq-default-template-settings');
      try {
        await configureSharedLearnerDefault(page, workspaceId,
          profile.name === 'chromium-desktop' ? 'Default' : 'Required', template, checkpoint, templateHostDetach);
      } finally {
        templateHostDetach?.stop();
      }
      phase = 'manager';
      onPhase(profile.name, phase);
      const open = page.getByTestId('shared-registration-open');
      const panel = page.getByTestId('shared-registration-links');
      const save = panel.getByTestId('shared-registration-save');
      const authoring = panel.getByRole('checkbox', { name: 'Allow new members to create and publish their own surveys' });
      hostDetach = await observeHostDetach(page, 'app-shared-registration-links');
      observation = observeManagerIssue(page, path, hostDetach?.reported, new URL(baseURL).origin);
      await page.goto('/app/workspaces/' + workspaceId + '/members', { waitUntil: 'domcontentloaded' });
      const issued = await issueFromMembers(page, open, panel, path, checkpoint, observation, hostDetach);
      checkpoint('manager-share-response');
      requireStatus(issued, 201, 'shared browser issuance');
      const data = (await readJson(issued, 'shared browser issuance')).data;
      if (data.link.enableOwnSurveyAuthoring !== true) throw new Error('Own survey policy was not persisted.');
      const linkId = requiredString(data.link, 'linkId', 'shared issuance');
      const token = requiredString(data, 'token', 'shared issuance');
      if (!/^[0-9a-f]{64}$/u.test(token)) throw new Error('Noncanonical shared credential.');
      checkpoint('manager-share-url');
      const urlInput = panel.getByTestId('shared-registration-url');
      await expect(urlInput).toBeVisible();
      const sharedUrl = await urlInput.inputValue();
      const parsed = new URL(sharedUrl);
      if (parsed.origin !== new URL(baseURL).origin || parsed.pathname !== '/app/register/invite' ||
          parsed.search || parsed.hash !== '#shared=' + token)
        throw new Error('Invalid shared URL projection.');
      observation.beginShareAccessObservation();
      checkpoint('manager-share-qr-projection');
      if (data.share) {
        if (data.share.url !== sharedUrl) throw new Error('QR and shared URL differ.');
        const image = panel.getByTestId('shared-registration-qr');
        checkpoint('manager-share-qr-visible');
        await expect(image).toBeVisible();
        checkpoint('manager-share-qr-decoded');
        await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
      } else if (['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
        throw new Error('Approved loopback issuance lacked QR material.');
      }
      checkpoint('manager-share-dismiss-click');
      const dismiss = panel.getByTestId('shared-registration-dismiss');
      const dismissObserver = await observeDismissClick(page);
      try {
        await dismiss.click();
      } catch (error) {
        observation.stop();
        const failurePhase = await dismissButtonFailurePhase(dismiss);
        dismissEvidence = await dismissObserver?.evaluate(observer => observer.read()).catch(() => undefined);
        checkpoint(failurePhase, undefined, { dismissEvidence });
        throw error;
      } finally {
        await dismissObserver?.evaluate(observer => observer.stop()).catch(() => {});
        await dismissObserver?.dispose().catch(() => {});
      }
      checkpoint('manager-share-dismiss-url');
      await expect(urlInput).toHaveCount(0);
      checkpoint('manager-share-dismiss-qr');
      await expect(panel.getByTestId('shared-registration-qr')).toHaveCount(0);
      observation.stop();
      hostDetach?.stop();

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
          if (expected === 200) await expect(landing.getByTestId('shared-registration-preview')).toBeVisible();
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
            await landing.waitForURL(url => url.pathname === '/app/workspaces/' + workspaceId + '/survey-forms', { timeout: 30_000 });
            const me = await guest.request.get('/api/auth/me');
            requireStatus(me, 200, 'shared browser current session');
            const user = await readJson(me, 'shared current session');
            if (user.email !== email || !user.workspaces.some(item => item.id === workspaceId))
              throw new Error('Shared browser membership/session mismatch.');
            userIds.push(requiredString(user, 'userId', 'shared browser current session'));
            phase = 'workspace-survey-authoring';
            onPhase(profile.name, phase);
            const survey = await createOwnSurvey(landing, workspaceId, template);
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

      const emails = Array.from({ length: 3 }, () => 'mbj02-shared-' + randomUUID() + '@example.test');
      for (const email of emails) {
        await register(email, 200);
      }
      if (userIds.length !== 3 || new Set(userIds).size !== 3) throw new Error('Separate user identities were not established.');
      if (surveys.length !== 3 || new Set(surveys.map(survey => survey.id)).size !== 3)
        throw new Error('Separate authored surveys were not established.');
      await register('mbj02-shared-' + randomUUID() + '@example.test', 404);

      checkpoint('existing-account-reentry');
      const returning = await browser.newContext(options);
      try {
        await returning.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
        const landing = await returning.newPage();
        await landing.goto(sharedUrl, { waitUntil: 'domcontentloaded' });
        const toggleSignIn = landing.getByTestId('shared-registration-toggle-sign-in');
        await expect(toggleSignIn).toBeEnabled();
        await toggleSignIn.click();
        const signInForm = landing.getByTestId('shared-registration-sign-in-form');
        await expect(signInForm).toBeVisible();
        await signInForm.locator('input[name="email"]').fill(emails[0]);
        await signInForm.locator('input[name="password"]').fill(inviteePassword);
        checkpoint('existing-account-login');
        const signIn = signInForm.getByRole('button', { name: 'Sign in', exact: true });
        await signIn.click({ trial: true });
        const [signedIn] = await Promise.all([observe(landing, 'POST', '/api/auth/login'),
          signIn.click({ timeout: 10_000 })]);
        requireStatus(signedIn, 200, 'existing account signed in at shared invitation');
        checkpoint('existing-account-reentry');
        const join = landing.getByTestId('shared-registration-join');
        await expect(join).toBeEnabled();
        const [joined] = await Promise.all([observe(landing, 'POST', '/api/auth/join-by-shared-link'), join.click()]);
        requireStatus(joined, 200, 'existing account reentered without capacity');
        await landing.waitForURL(url => url.pathname === '/app/workspaces/' + workspaceId + '/survey-forms');
        const current = await readJson(await returning.request.get('/api/auth/me'), 'returning account session');
        if (current.userId !== userIds[0]) throw new Error('Reentry did not preserve the account.');
      } finally {
        await returning.close();
      }

      phase = 'manager-settings';
      onPhase(profile.name, phase);
      await page.goto('/app/workspaces/' + workspaceId + '/members', { waitUntil: 'domcontentloaded' });
      checkpoint('manager-settings-open-enabled');
      await expect(open).toBeEnabled();
      checkpoint('manager-settings-open-click');
      await open.click();
      checkpoint('manager-settings-share-url-absent');
      await expect(urlInput).toHaveCount(0);
      checkpoint('manager-settings-share-qr-absent');
      await expect(panel.getByTestId('shared-registration-qr')).toHaveCount(0);
      const row = panel.getByTestId('shared-registration-row-' + linkId);
      checkpoint('manager-settings-row-ready');
      await expect(row).toContainText('Registered: 3 / 3');
      checkpoint('manager-settings-edit');
      await row.getByTestId('shared-registration-edit').click();
      await expect(row.getByTestId('shared-registration-edit')).toBeDisabled();
      await expect(row.getByTestId('shared-registration-revoke')).toBeDisabled();
      await expect(authoring).toBeChecked();
      await authoring.uncheck();
      await panel.locator('input[name="limit"]').fill('4');
      await panel.locator('input[name="days"]').fill('10');
      checkpoint('manager-settings-save');
      const update = page.waitForResponse(response => response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname === path + '/' + linkId);
      await save.click();
      requireStatus(await update, 200, 'shared browser settings');
      await expect(row).toContainText('Registered: 3 / 4');
      checkpoint('manager-settings-revoke');
      await row.getByTestId('shared-registration-revoke').click();
      const revocation = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === path + '/' + linkId + '/revoke');
      await panel.getByTestId('shared-registration-confirm-revoke').click();
      requireStatus(await revocation, 200, 'shared browser revocation');
      await expect(row).toContainText('Revoked');
      await expect(row.getByTestId('shared-registration-edit')).toBeDisabled();
      await expect(row.getByTestId('shared-registration-revoke')).toBeDisabled();
      await register('mbj02-shared-' + randomUUID() + '@example.test', 404);

      checkpoint('manager-settings-metadata');
      const listing = await api.get(path + '?page=1&pageSize=25');
      requireStatus(listing, 200, 'shared registration metadata');
      const metadata = await readJson(listing, 'shared registration metadata');
      const stored = metadata.data.items.find(item => item.linkId === linkId);
      if (!stored || stored.registrationCount !== 3 || stored.registrationLimit !== 4 || !stored.revokedAtUtc ||
          stored.enableOwnSurveyAuthoring !== false ||
          JSON.stringify(metadata).includes(token) || stored.share || stored.tokenHash)
        throw new Error('Persisted registration count or metadata privacy mismatch.');
      await configureSharedLearnerDefault(page, workspaceId, 'Inherit', null, checkpoint);
      cases.push({ name: 'shared-' + profile.name + '-journey', distinctRegisteredUsers: 3,
        fullLinkDenied: true, settingsChanged: true, revokedLinkDenied: true,
        metadataPrivacyVerified: true, qrVerified: !!data.share, actionDisablementVerified: true,
        ownSurveysPublishedAndAnswered: true, otherAuthorDenied: true, defaultTemplateProvisioned: true,
        existingAccountReentered: true });
      await manager.close();
    } catch {
      if (isSharePanelFailurePhase(phase)) {
        const accessSnapshot = observation?.shareAccessEvidence();
        const shareAccessEvidence = validShareAccessEvidence(phase, accessSnapshot) ? accessSnapshot : undefined;
        const sharePanelEvidence = await hostDetach?.sampleSharePanel();
        if (sharePanelEvidence || shareAccessEvidence)
          checkpoint(phase, undefined, { dismissEvidence, sharePanelEvidence, shareAccessEvidence });
      }
      throw new Error('Shared registration browser journey failed in ' + profile.name + ' at ' + phase + '.');
    } finally {
      observation?.stop();
      hostDetach?.stop();
      await browser.close();
    }
  }
  return cases;
}

