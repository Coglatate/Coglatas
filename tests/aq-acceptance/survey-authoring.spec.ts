import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { devices, expect, test, type APIRequestContext, type Browser, type ElementHandle, type Locator, type Page, type Request, type Response, type WebSocket } from '@playwright/test';
import { loginViaApi } from '../functional/helpers/auth';
import { csrfAwareRequest } from '../functional/helpers/csrf';

const core = '/api/v1/core';
const formPath = core + '/forms';

function tenantHeaders(actor: 'SYNTHETIC' | 'FOREIGN'): Record<string, string> {
  const slug = process.env[`COGLATAS_AQ_${actor}_TENANT_SLUG`];
  return slug ? { 'X-Tenant-Slug': slug } : {};
}

test.use({ extraHTTPHeaders: tenantHeaders('SYNTHETIC') });

function fixture(key: string): string {
  const value = process.env[`COGLATAS_AQ_${key}`];
  if (!value) throw new Error(`Missing AQ authoring fixture setting COGLATAS_AQ_${key}.`);
  return value;
}

function credentials(actor: 'SYNTHETIC' | 'FOREIGN') {
  const email = fixture(`${actor}_EMAIL`);
  if (!email.toLowerCase().endsWith('@example.test')) throw new Error('AQ authoring requires synthetic accounts.');
  return { email, password: fixture(`${actor}_PASSWORD`) };
}

async function readTenant(api: APIRequestContext, slug: string): Promise<string> {
  const response = await api.get('/api/tenants/current');
  expect(response.status()).toBe(200);
  const tenant = await response.json() as { tenantId: string };
  expect(tenant).toMatchObject({ tenantSlug: slug, isAvailable: true, isPlatformScope: false });
  expect(tenant.tenantId).toMatch(/^[0-9a-f-]{36}$/i);
  return tenant.tenantId;
}

function observe(page: Page, method: string, path: string): Promise<Response> {
  return page.waitForResponse(response =>
    response.request().method() === method && new URL(response.url()).pathname === path, { timeout: 25_000 })
    .catch((cause: unknown) => { throw new Error(`The browser did not complete ${method} ${path}.`, { cause }); });
}

function workspaceRealtimeReady(page: Page, workspaceId: string): () => boolean {
  const authorized = new Set<WebSocket>();
  page.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/hubs/app') return;
    const requested = new Set<string>();
    socket.on('framesent', ({ payload }) => {
      for (const frame of payload.toString().split('\x1e').filter(Boolean)) {
        const message = JSON.parse(frame) as { target?: string; arguments?: unknown[]; invocationId?: string };
        if (message.arguments?.[0] !== workspaceId) continue;
        if (message.target === 'SubscribeWorkspace' && message.invocationId) requested.add(message.invocationId);
        if (message.target === 'UnsubscribeWorkspace') {
          requested.clear();
          authorized.delete(socket);
        }
      }
    });
    socket.on('framereceived', ({ payload }) => {
      for (const frame of payload.toString().split('\x1e').filter(Boolean)) {
        const message = JSON.parse(frame) as { invocationId?: string; result?: { allowed?: boolean } };
        if (message.invocationId && requested.delete(message.invocationId) && message.result?.allowed) authorized.add(socket);
      }
    });
    socket.on('close', () => authorized.delete(socket));
  });
  return () => authorized.size > 0;
}

async function readData<T>(response: Response, status: number): Promise<T> {
  expect(response.status()).toBe(status);
  return (await response.json() as { data: T }).data;
}

async function readSavedWorkspaceDraft(page: Page, formId: string, waitForSaveMessage = true) {
  if (waitForSaveMessage) await expect(page.getByText('下書きを保存しました。', { exact: true })).toBeVisible();
  const response = await page.request.get(`${formPath}/${formId}/question-draft`);
  expect(response.status()).toBe(200);
  const { data } = await response.json() as { data: {
    revision: number;
    sections?: { sectionKey: string; label: string; labelTranslations?: { ja?: string } }[];
    questions: { field: { fieldKey: string; label: string; options?: { optionKey: string; label: string; labelTranslations?: { ja?: string } }[] } }[];
  } };
  expect(data.revision).toBeGreaterThan(0);
  return data;
}

async function editWithKeyboard(row: Locator, label: string, openSettings?: () => Promise<Locator>) {
  const input = row.getByRole('textbox', { name: '設問 1', exact: true });
  await input.fill(label.slice(0, -1));
  await input.press('End');
  await input.press(label.at(-1)!);
  await expect(input).toHaveValue(label);
  const settings = openSettings ? await openSettings() : row;
  const summary = settings.locator('summary');
  await summary.press('Enter');
  await expect(settings.locator('details')).toHaveAttribute('open', '');
  const minimum = settings.locator('[data-setting="minLength"]');
  await minimum.press('3');
  await expect(minimum).toHaveValue('3');
}

async function openQuestionProperties(editor: Locator, position: number): Promise<Locator> {
  const trigger = editor.getByRole('button', { name: '設問のプロパティ ' + position, exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.focus();
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  const properties = editor.locator('app-aq-draft-inspector');
  await expect(properties).toBeVisible();
  return properties;
}

async function returnToWorkspaceCard(properties: Locator) {
  await properties.getByRole('button', { name: 'カードに戻る', exact: true }).press('Enter');
}

async function readPublication(page: Page, formId: string, fields: unknown[], draftRevision: number, click: () => Promise<void>) {
  const versionsPath = `${formPath}/${formId}/versions`;
  const publication = observe(page, 'POST', versionsPath);
  await click();
  const response = await publication;
  const { id, versionNo } = await readData<{ id: string; versionNo: number }>(response, 201);
  expect(response.request().postDataJSON()).toMatchObject({ action: 'publish', expectedDraftRevision: draftRevision });
  expect(versionNo).toBe(1);

  const persisted = await page.request.get(`${versionsPath}/${id}`);
  expect(persisted.status()).toBe(200);
  const { data } = await persisted.json();
  expect(data.fields).toMatchObject(fields);
  return id;
}

async function openEventReception(page: Page, eventId: string, checkpoint?: (name: string) => void) {
  await page.goto(`/app/aq/manage/${eventId}`);
  checkpoint?.('event-draft-route-ready');
  await expect(page.getByTestId('aq-refresh-management')).toBeEnabled({ timeout: 25_000 });
  const eventFormTitle = page.getByRole('textbox', { name: '新しいフォーム名', exact: true });
  const setReception = page.getByRole('button', { name: '受付を設定', exact: true });
  await expect(eventFormTitle.or(setReception)).toBeVisible();
  if (await setReception.isVisible()) {
    checkpoint?.('event-draft-reception-configure');
    await page.getByRole('textbox', { name: '受付開始', exact: true }).fill(new Date(Date.now() - 120_000).toISOString());
    await page.getByRole('textbox', { name: '受付終了', exact: true }).fill(new Date(Date.now() + 600_000).toISOString());
    await page.getByRole('textbox', { name: '公開プログラムの時間帯', exact: true }).fill('UTC');
    const configuring = observe(page, 'PATCH', `${core}/events/${eventId}/feedback-settings`);
    await setReception.click();
    const configured = await configuring;
    checkpoint?.('event-draft-reception-confirm');
    expect(configured.status()).toBe(200);
  }
  return eventFormTitle;
}

test('authors and publishes a generic survey and Event common survey through the shared editor', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  // The disposable backend fixture grants the operator authoring and publication
  // within this Workspace and Event. The foreign actor belongs to a separate Tenant.
  const workspaceId = encodeURIComponent(fixture('WORKSPACE_ID'));
  const eventId = encodeURIComponent(fixture('EVENT_ID'));
  const projectId = fixture('EVENT_PROJECT_ID');
  const primaryTenantSlug = fixture('SYNTHETIC_TENANT_SLUG');
  const foreignTenantSlug = fixture('FOREIGN_TENANT_SLUG');
  expect(foreignTenantSlug).not.toBe(primaryTenantSlug);
  const suffix = randomUUID();
  const workspaceTitle = `Synthetic workspace survey ${suffix}`;
  const eventTitle = `Synthetic Event survey ${suffix}`;
  checkpoint('authenticate');
  const operator = await loginViaApi(page.request, credentials('SYNTHETIC'));
  expect(typeof operator.userId).toBe('string');
  const primaryTenant = await readTenant(page.request, primaryTenantSlug);

  checkpoint('workspace-draft');
  await page.goto(`/app/workspaces/${workspaceId}/survey-forms`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('realtime-connection-state')).toHaveText('Realtime updates connected.');
  await page.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(workspaceTitle);
  const workspaceCreate = observe(page, 'POST', formPath);
  await page.getByRole('button', { name: '下書きを作成', exact: true }).click();
  const workspaceCreated = await workspaceCreate;
  if (workspaceCreated.status() !== 201) {
    testInfo.annotations.push({ type: 'aq-workspace-draft-http-status', description: String(workspaceCreated.status()) });
  }
  const workspaceForm = await readData<{ id: string }>(workspaceCreated, 201);
  expect(workspaceCreated.request().postDataJSON()).toEqual({
    owner: { scopeType: 'workspace', scopeId: workspaceId }, purpose: 'survey', title: workspaceTitle,
  });
  await page.getByRole('button', { name: `下書きを編集 · ${workspaceTitle}`, exact: true }).click();
  const editorUrl = new URL(`/app/workspaces/${workspaceId}/survey-forms/${workspaceForm.id}/edit`, page.url()).href;
  await expect(page).toHaveURL(editorUrl);
  const workspaceEditor = page.locator('app-aq-workspace-draft-editor');
  const workspaceRow = workspaceEditor.locator('app-aq-common-question-row');
  let previousDraftRevision = 0;
  const readWorkspaceSave = async (stage: string, editor: ElementHandle) => {
    checkpoint(stage);
    const saved = await readSavedWorkspaceDraft(page, workspaceForm.id).catch(async (error: unknown) => {
      if (await editor.evaluate(node => node.isConnected)) throw error;
      checkpoint('workspace-editor-reset');
      await expect(workspaceEditor.getByRole('heading', { name: workspaceTitle, exact: true })).toBeVisible();
      return readSavedWorkspaceDraft(page, workspaceForm.id, false);
    });
    expect(saved.revision).toBeGreaterThan(previousDraftRevision);
    previousDraftRevision = saved.revision;
    return saved;
  };
  const firstEditor = await workspaceEditor.elementHandle();
  await page.getByRole('button', { name: '自由記述の設問を追加', exact: true }).click();
  await editWithKeyboard(workspaceRow, 'Workspace common review', () => openQuestionProperties(workspaceEditor, 1));
  await returnToWorkspaceCard(workspaceEditor.locator('app-aq-draft-inspector'));
  const firstSave = await readWorkspaceSave('workspace-first-save', firstEditor);
  expect(firstSave.questions[0].field).toMatchObject({ label: 'Workspace common review', constraints: { minLength: 3 } });
  const secondEditor = await workspaceEditor.elementHandle();
  await page.getByRole('button', { name: '自由記述の設問を追加', exact: true }).click();
  await workspaceRow.nth(1).getByRole('textbox', { name: '設問 2', exact: true }).fill('First after reorder');
  const beforeMove = await readWorkspaceSave('workspace-second-save', secondEditor);
  expect(beforeMove.questions[1].field.label).toBe('First after reorder');
  const reorderEditor = await workspaceEditor.elementHandle();
  await page.getByRole('button', { name: '設問 2 上へ移動', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: '設問 1 下へ移動', exact: true })).toBeFocused();
  const workspaceDraft = await readWorkspaceSave('workspace-reorder-save', reorderEditor);
  const reorderedFields = [beforeMove.questions[1].field, beforeMove.questions[0].field];
  expect(workspaceDraft.questions.map(question => question.field)).toEqual(reorderedFields);

  const staleSave = await csrfAwareRequest(page.request, 'PUT', `${formPath}/${workspaceForm.id}/question-draft`, {
    data: { expectedVersionNo: beforeMove.revision, fields: beforeMove.questions.map(question => question.field) },
  });
  expect(staleSave.status()).toBe(409);

  checkpoint('workspace-reopen');
  await page.evaluate(() => localStorage.setItem('coglatas.locale', 'en'));
  await page.reload();
  await expect(page).toHaveURL(editorUrl);
  await expect(workspaceRow.nth(0).getByRole('textbox', { name: 'Question 1', exact: true })).toHaveValue('First after reorder');
  await expect(workspaceRow.nth(1).getByRole('textbox', { name: 'Question 2', exact: true })).toHaveValue('Workspace common review');
  await expect(page.getByRole('button', { name: 'Question 1 Move up', exact: true })).toBeDisabled();
  checkpoint('workspace-shared-draft-order');
  const draftOrder = JSON.parse(await readFile(new URL(
    '../../frontend/src/app/features/aq/aq-draft-order.vectors.json', import.meta.url), 'utf8')) as {
    initial: string[];
    states: { action: string; keys: string[] }[];
  };
  const draftOrderRoute = `${formPath}/${workspaceForm.id}/question-draft`;
  const aliases = new Map(beforeMove.questions.map((question, index) => [
    question.field.fieldKey, draftOrder.initial[index],
  ]));
  const normalizedOrder = (saved: Awaited<ReturnType<typeof readSavedWorkspaceDraft>>) =>
    saved.questions.map(question => aliases.get(question.field.fieldKey));
  const [moved, inserted, removed] = draftOrder.states;
  expect(normalizedOrder(await readSavedWorkspaceDraft(page, workspaceForm.id, false))).toEqual(moved.keys);

  let lastRevision = workspaceDraft.revision;
  const saveOrder = async (change: () => Promise<void>) => {
    const response = observe(page, 'PUT', draftOrderRoute);
    await change();
    expect((await response).status()).toBe(200);
    const saved = await readSavedWorkspaceDraft(page, workspaceForm.id, false);
    expect(saved.revision).toBeGreaterThan(lastRevision);
    lastRevision = saved.revision;
    return saved;
  };
  const withInsertion = await saveOrder(async () => {
    await workspaceEditor.getByRole('button', { name: inserted.action, exact: true }).click();
    await workspaceRow.nth(1).getByRole('textbox', { name: 'Question 2', exact: true }).fill('Temporary inserted question');
  });
  const newKeys = withInsertion.questions.map(question => question.field.fieldKey).filter(key => !aliases.has(key));
  expect(newKeys).toHaveLength(1);
  aliases.set(newKeys[0], 'inserted');
  expect(normalizedOrder(withInsertion)).toEqual(inserted.keys);

  const afterRemoval = await saveOrder(() => workspaceEditor.getByRole('button', { name: removed.action, exact: true }).click());
  expect(normalizedOrder(afterRemoval)).toEqual(removed.keys);

  const restoredOrder = await csrfAwareRequest(page.request, 'PUT', draftOrderRoute, {
    data: { expectedVersionNo: lastRevision, fields: reorderedFields },
  });
  expect(restoredOrder.status()).toBe(200);
  expect(normalizedOrder(await readSavedWorkspaceDraft(page, workspaceForm.id, false))).toEqual(moved.keys);
  await page.evaluate(() => localStorage.setItem('coglatas.locale', 'ja'));
  await page.reload();
  await expect(page).toHaveURL(editorUrl);
  await expect(workspaceRow.nth(0).getByRole('textbox', { name: '設問 1', exact: true })).toHaveValue('First after reorder');
  await expect(workspaceRow.nth(1).getByRole('textbox', { name: '設問 2', exact: true })).toHaveValue('Workspace common review');
  checkpoint('workspace-sections');
  const draftPath = `${formPath}/${workspaceForm.id}/question-draft`;
  const addSection = page.getByRole('button', { name: 'セクションを追加', exact: true });
  await addSection.click();
  await page.getByRole('textbox', { name: 'セクション 1', exact: true }).fill('Introduction');
  await addSection.click();
  await page.getByRole('textbox', { name: 'セクション 2', exact: true }).fill('Details');
  const secondProperties = await openQuestionProperties(workspaceEditor, 2);
  await secondProperties.getByRole('combobox', { name: '設問 2 · セクション', exact: true }).selectOption({ label: 'Details' });
  await returnToWorkspaceCard(secondProperties);
  const firstProperties = await openQuestionProperties(workspaceEditor, 1);
  await firstProperties.getByRole('combobox', { name: '設問 1 · セクション', exact: true }).selectOption({ label: 'Introduction' });
  await returnToWorkspaceCard(firstProperties);
  const sectionSave = observe(page, 'PUT', draftPath);
  await page.getByRole('button', { name: 'セクション 2 上へ移動', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'セクション 1 下へ移動', exact: true })).toBeFocused();
  expect((await sectionSave).status()).toBe(200);
  const sectioned = await readSavedWorkspaceDraft(page, workspaceForm.id);
  expect(sectioned.sections?.map(section => section.label)).toEqual(['Details', 'Introduction']);
  const sectionUndo = observe(page, 'PUT', draftPath);
  await page.getByRole('button', { name: '設問の編集を元に戻す', exact: true }).press('Enter');
  expect((await sectionUndo).status()).toBe(200);
  const sectionRedo = observe(page, 'PUT', draftPath);
  await page.getByRole('button', { name: '設問の編集をやり直す', exact: true }).press('Enter');
  expect((await sectionRedo).status()).toBe(200);
  const redone = await readSavedWorkspaceDraft(page, workspaceForm.id);
  expect(redone.sections).toEqual(sectioned.sections);
  await page.reload();
  await expect(page).toHaveURL(editorUrl);
  const savedProperties = await openQuestionProperties(workspaceEditor, 1);
  await expect(savedProperties.getByRole('combobox', { name: '設問 1 · セクション', exact: true }))
    .toHaveValue(sectioned.sections![0].sectionKey);
  await returnToWorkspaceCard(savedProperties);
  await expect(page.getByRole('button', { name: 'セクションを削除 1', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'プレビュー', exact: true }).click();
  await page.getByRole('button', { name: 'フォームの表示をプレビュー', exact: true }).click();
  const preview = page.locator('app-aq-design-preview');
  await expect(preview.getByRole('heading', { name: 'Details' })).toBeVisible();
  await preview.getByRole('textbox', { name: 'Workspace common review', exact: true }).fill('Synthetic preview');
  await preview.getByRole('button', { name: '次のページ', exact: true }).press('Enter');
  await expect(preview.getByRole('heading', { name: 'Introduction' })).toBeVisible();
  await preview.getByRole('textbox', { name: 'First after reorder', exact: true }).fill('Second preview answer');
  await preview.getByRole('button', { name: '送信', exact: true }).press('Enter');
  await expect(preview.getByText('プレビューの回答を確認しました。')).toBeVisible();
  const stillSaved = await page.request.get(draftPath);
  expect(await stillSaved.json()).toMatchObject({ data: { revision: redone.revision } });
  checkpoint('workspace-publish');
  await page.getByRole('button', { name: '初回公開を確認', exact: true }).click();
  await readPublication(page, workspaceForm.id, [
    { fieldKey: reorderedFields[1].fieldKey, label: 'Workspace common review',
      constraints: { minLength: 3, section: sectioned.sections![0] } },
    { fieldKey: reorderedFields[0].fieldKey, label: 'First after reorder',
      constraints: { section: sectioned.sections![1] } },
  ], redone.revision, () =>
    page.getByRole('button', { name: '保存した設問を公開', exact: true }).click());

  checkpoint('event-draft');
  const eventFormTitle = await openEventReception(page, eventId, checkpoint);
  checkpoint('event-draft-create-ready');
  await eventFormTitle.fill(eventTitle);
  const createEventForm = page.getByRole('button', { name: '共通フォームを追加', exact: true });
  checkpoint('event-draft-create-enabled');
  await expect(createEventForm).toBeEnabled();
  checkpoint('event-draft-create-focus');
  await createEventForm.focus();
  await expect(createEventForm).toBeFocused();
  // Keep the observed node so a subsequent render cannot redirect the diagnostic read.
  const observedCreateButton = await createEventForm.elementHandle({ timeout: 1_000 }).catch(() => null);
  const createActivation = await observedCreateButton?.evaluateHandle(button => {
    const originalButton = button as HTMLButtonElement;
    const originalForm = originalButton.form;
    if (!originalForm) return null;
    const document = originalButton.ownerDocument;
    const formSelector = 'section[aria-labelledby="aq-management-questions"] > form';
    const matchesForm = (form: HTMLFormElement | null): form is HTMLFormElement =>
      Boolean(form && (form === originalForm || form.matches(formSelector)));
    let keydown = false, click = false, invalid = false;
    let submitEvent: Event | undefined;
    let commandObserved = false, commandButtonReplaced = false, commandFormReplaced = false;
    const validity = (form: HTMLFormElement) => {
      const title = form.querySelector<HTMLInputElement>('input[type="text"][required]');
      const description = form.querySelector('textarea');
      return { titlePresent: Boolean(title?.value.trim()), titleValid: title?.validity.valid === true,
        descriptionValid: description?.validity.valid === true };
    };
    let fields = validity(originalForm);
    const activation = (event: Event) => {
      if (!event.isTrusted || !(event.target instanceof Element) ||
          (event.type === 'keydown' && (event as KeyboardEvent).key !== 'Enter')) return;
      const control = event.target.closest<HTMLButtonElement>('button[type="submit"]');
      if (!control || !matchesForm(control.form)) return;
      if (!commandObserved) {
        commandObserved = true;
        commandButtonReplaced = control !== originalButton;
        commandFormReplaced = control.form !== originalForm;
        fields = validity(control.form);
      }
      if (control === originalButton && event.type === 'keydown') keydown = true;
      if (control === originalButton && event.type === 'click') click = true;
    };
    const onSubmit = (event: Event) => {
      if (event.isTrusted && event.target instanceof HTMLFormElement && matchesForm(event.target)) submitEvent ??= event;
    };
    const onInvalid = (event: Event) => {
      const control = event.target;
      if (event.isTrusted &&
          (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement) &&
          matchesForm(control.form)) invalid = true;
    };
    document.addEventListener('keydown', activation, true);
    document.addEventListener('click', activation, true);
    document.addEventListener('submit', onSubmit, true);
    document.addEventListener('invalid', onInvalid, true);
    return {
      read: () => ({
        keydown, click, connected: originalButton.isConnected,
        focused: document.activeElement === originalButton, disabled: originalButton.matches(':disabled'),
        commandObserved, commandButtonReplaced, commandFormReplaced, submit: Boolean(submitEvent), invalid, ...fields,
        ...(submitEvent ? { submitPrevented: submitEvent.defaultPrevented } : {}),
      }),
      stop() {
        document.removeEventListener('keydown', activation, true);
        document.removeEventListener('click', activation, true);
        document.removeEventListener('submit', onSubmit, true);
        document.removeEventListener('invalid', onInvalid, true);
      },
    };
  }).catch(() => null); // Diagnostic setup must not change qualification.
  checkpoint('event-draft-create-command');
  const eventCreate = observe(page, 'POST', formPath);
  let requestObserved = false;
  const markDraftRequest = (request: Request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === formPath) {
      requestObserved = true;
    }
  };
  page.on('request', markDraftRequest);
  let eventCreated: Response;
  try {
    await createEventForm.press('Enter');
    checkpoint('event-draft-create-await-response');
    eventCreated = await eventCreate.catch(async (error: unknown) => {
      checkpoint(requestObserved
        ? 'event-draft-create-request-without-response'
        : 'event-draft-create-request-not-observed');
      try {
        const observation = await createActivation?.evaluate(observer => observer?.read());
        if (observation) testInfo.annotations.push({ type: 'aq-event-create-observation',
          description: JSON.stringify({ ...observation, request: requestObserved }) });
      } catch { /* A destroyed document supplies no diagnostic evidence. */ }
      throw error;
    });
  } finally {
    page.off('request', markDraftRequest);
    await createActivation?.evaluate(observer => observer?.stop()).catch(() => {});
    await createActivation?.dispose().catch(() => {});
    await observedCreateButton?.dispose().catch(() => {});
  }
  checkpoint('event-draft-create-receipt');
  if (eventCreated.status() !== 201) {
    testInfo.annotations.push({ type: 'aq-event-draft-http-status', description: String(eventCreated.status()) });
  }
  const eventForm = await readData<{ id: string }>(eventCreated, 201);
  expect(eventCreated.request().postDataJSON()).toEqual({
    owner: { scopeType: 'project', scopeId: projectId }, purpose: 'survey', title: eventTitle,
  });
  await expect(page.getByTestId('aq-common-form')).toHaveValue(eventForm.id);
  checkpoint('event-draft-edit-questions');
  await page.getByRole('textbox', { name: '質問文', exact: true }).fill('Event draft question');
  await page.getByRole('button', { name: '設問を追加', exact: true }).click();
  const eventRow = page.locator('app-aq-common-question-row');
  await editWithKeyboard(eventRow, 'Event common review', () => openQuestionProperties(page.getByTestId('aq-event-editor'), 1));
  const eventDraftPath = `${formPath}/${eventForm.id}/question-draft`;
  const saveEventDraft = page.getByTestId('aq-event-editor').getByTestId('aq-save-question-draft');
  await expect(saveEventDraft).toBeEnabled();
  await saveEventDraft.focus();
  await expect(saveEventDraft).toBeFocused();
  checkpoint('event-draft-save-command');
  const eventSave = observe(page, 'PUT', eventDraftPath);
  await saveEventDraft.press('Enter');
  const eventSaved = await eventSave;
  checkpoint('event-draft-save-receipt');
  const eventDraft = await readData<{ revision: number }>(eventSaved, 200);
  expect(eventDraft.revision).toBeGreaterThan(0);

  const presentationTitle = `Synthetic presentation ${suffix}`;
  const presentationsPath = `${core}/events/${eventId}/presentations`;
  const eventOverviewPath = `/app/aq/manage/${eventId}`;
  const presentation = await csrfAwareRequest(page.request, 'POST', presentationsPath, {
    data: { schedule: { title: presentationTitle,
      startAt: new Date().toISOString(), endAt: new Date(Date.now() + 60_000).toISOString() } },
  });
  expect(presentation.status()).toBe(201);
  const { data: createdPresentation } = await presentation.json() as { data: { presentation: { id: string; title: string } } };

  checkpoint('foreign-denials');
  const foreign = await browser.newContext({
    baseURL: fixture('SYNTHETIC_ORIGIN'),
    extraHTTPHeaders: tenantHeaders('FOREIGN'),
  });
  try {
    const foreignApi = foreign.request;
    await loginViaApi(foreignApi, credentials('FOREIGN'));
    expect(await readTenant(foreignApi, foreignTenantSlug)).not.toBe(primaryTenant);
    const deniedReorder = await csrfAwareRequest(foreignApi, 'PUT', `${formPath}/${workspaceForm.id}/question-draft`, {
      data: { expectedVersionNo: workspaceDraft.revision, fields: beforeMove.questions.map(question => question.field) },
    });
    expect(deniedReorder.status()).toBe(404);
    const foreignPublication = await csrfAwareRequest(foreignApi, 'POST', `${formPath}/${eventForm.id}/versions`, {
      data: { action: 'publish', expectedVersionNo: 1, expectedDraftRevision: eventDraft.revision },
    });
    expect(foreignPublication.status()).toBe(404);

    checkpoint('presentation-grid-denied');
    const deniedPresentations = await foreignApi.get(presentationsPath);
    expect(deniedPresentations.status()).toBe(404);
    expect(await deniedPresentations.text()).not.toContain(presentationTitle);
    const foreignPage = await foreign.newPage();
    await foreignPage.goto(eventOverviewPath, { waitUntil: 'domcontentloaded' });
    const deniedOverview = foreignPage.locator('.aq-management');
    await expect(deniedOverview.getByRole('alert').filter({
      hasText: '操作を完了できませんでした。アクセス権や現在の設定を確認してください。',
    })).toBeVisible();
    await expect(deniedOverview.getByTestId('aq-presentation-grid-view')).toHaveCount(0);
    await expect(deniedOverview.getByTestId('aq-presentation-grid')).toHaveCount(0);
    await expect(deniedOverview.getByText(presentationTitle, { exact: true })).toHaveCount(0);
  } finally {
    await foreign.close();
  }

  checkpoint('event-publish');
  await page.getByTestId('aq-event-editor').getByRole('button', { name: '公開管理', exact: true }).click();
  const commonVersionId = await readPublication(page, eventForm.id, [{ label: 'Event common review', constraints: { minLength: 3 } }], eventDraft.revision, () =>
    page.getByTestId('aq-publish-common').click());

  checkpoint('campaign-target');
  const campaignsPath = `${core}/events/${eventId}/survey-campaigns`;
  await expect(page.getByTestId('aq-common-form')).toHaveValue(eventForm.id);
  const version = page.getByTestId('aq-form-version');
  await version.selectOption(commonVersionId);
  await expect(version).toHaveValue(commonVersionId);
  const createCampaign = page.getByTestId('aq-event-editor')
    .getByRole('button', { name: 'このフォームでアンケートを作る', exact: true });
  await expect(createCampaign).toBeEnabled();
  await createCampaign.focus();
  await expect(createCampaign).toBeFocused();
  checkpoint('campaign-create-command');
  const campaignDispatch = page.waitForRequest(request => request.method() === 'POST' &&
    new URL(request.url()).pathname === campaignsPath, { timeout: 25_000 })
    .then(() => checkpoint('campaign-create-receipt'));
  const [campaign] = await Promise.all([
    observe(page, 'POST', campaignsPath),
    createCampaign.press('Enter'),
    campaignDispatch,
  ]);
  expect(campaign.request().postDataJSON()).toMatchObject({ formDefinitionId: eventForm.id, policyRef: eventId });
  const linked = await readData<{ id: string; eventId: string; formDefinitionId: string }>(campaign, 201);
  expect(linked).toMatchObject({ eventId, formDefinitionId: eventForm.id });

  checkpoint('campaign-wrong-parent');
  const wrongParent = await csrfAwareRequest(page.request, 'POST', campaignsPath, {
    data: { formDefinitionId: eventForm.id, policyRef: randomUUID() },
  });
  expect(wrongParent.status()).toBe(400);

  const targetsPath = `${core}/survey-campaigns/${linked.id}/targets`;
  const targetResponse = await csrfAwareRequest(page.request, 'POST', targetsPath, {
    data: { presentationId: createdPresentation.presentation.id, commonVersionId,
      settings: { enabled: true, resultsStopped: false } },
  });
  expect(targetResponse.status()).toBe(201);
  const { data: target } = await targetResponse.json();

  const eventManagementUrl = page.url();
  const detailUrl = '/app/aq/manage/' + eventId + '/presentations/' + createdPresentation.presentation.id;
  const participantPath = `${core}/presentations/${createdPresentation.presentation.id}/participants`;
  const participantEditor = page.getByRole('region', { name: `参加者を割り当てる · ${createdPresentation.presentation.title}`, exact: true });
  async function openParticipantRoster() {
    const realtime = page.getByTestId('realtime-connection-state');
    await expect(realtime).toHaveText('Realtime updates connected.');
    await expect(page.getByRole('heading', { level: 1, name: createdPresentation.presentation.title, exact: true })).toBeVisible();
    const openRoster = page.getByRole('button', { name: '参加者を割り当てる', exact: true });
    await expect(openRoster).toBeEnabled();
    const [roster] = await Promise.all([observe(page, 'GET', participantPath), openRoster.press('Enter')]);
    await expect(participantEditor).toBeVisible();
    return readData<{ versionNo: number; assignments: { personRef: string; role: string }[] }>(roster, 200);
  }
  async function reopenParticipantRosterAfterAuthorization() {
    await expect.poll(async () => {
      const response = await page.request.get('/internal/browser-smoke/authorization-outbox');
      expect(response.status()).toBe(200);
      return (await response.json() as { isSettled: boolean }).isSettled;
    }, { timeout: 25_000 }).toBe(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    return openParticipantRoster();
  }

  checkpoint('presentation-grid-authorized');
  const [presentationList] = await Promise.all([
    observe(page, 'GET', presentationsPath),
    page.goto(eventOverviewPath, { waitUntil: 'domcontentloaded' }),
  ]);
  const visiblePresentations = await readData<{ items: { presentation: { id: string; title: string } }[] }>(
    presentationList, 200,
  );
  const listedPresentation = visiblePresentations.items.find(row => row.presentation.id === createdPresentation.presentation.id);
  expect(listedPresentation?.presentation.title).toBe(presentationTitle);
  const gridView = page.getByTestId('aq-presentation-grid-view');
  await expect(gridView).toHaveAttribute('aria-pressed', 'false');
  await gridView.press('Enter');
  await expect(gridView).toHaveAttribute('aria-pressed', 'true');
  const grid = page.getByTestId('aq-presentation-grid');
  await expect(grid.getByRole('grid')).toBeVisible();
  await expect(grid.getByRole('gridcell', { name: presentationTitle, exact: true })).toBeVisible();
  await expect(page.getByTestId('aq-presentation-list')).toHaveCount(0);

  const assignFromGrid = grid.getByRole('button', { name: '参加者を割り当てる', exact: true }).and(
    grid.locator(`[data-grid-action-row-id="${createdPresentation.presentation.id}"]`),
  );
  if (!(await assignFromGrid.isVisible())) {
    await grid.locator('.ag-body-horizontal-scroll-viewport').evaluate(viewport => {
      viewport.scrollLeft = viewport.scrollWidth;
    });
  }
  await expect(assignFromGrid).toBeEnabled();
  const [gridRoster] = await Promise.all([observe(page, 'GET', participantPath), assignFromGrid.press('Enter')]);
  expect((await readData<{ assignments: unknown[] }>(gridRoster, 200)).assignments).toEqual([]);
  await expect(participantEditor).toBeVisible();
  await participantEditor.getByRole('button', { name: '編集を閉じる', exact: true }).click();

  checkpoint('presentation-participants-open');
  await page.goto(detailUrl, { waitUntil: 'domcontentloaded' });
  const initialParticipants = await openParticipantRoster();
  expect(initialParticipants.assignments).toHaveLength(0);
  const participant = participantEditor.getByRole('combobox', { name: '参加者', exact: true });
  await expect(participant.locator(`option[value="${operator.userId}"]`)).toHaveCount(1);
  await participant.selectOption(String(operator.userId));
  await participantEditor.getByRole('button', { name: '割り当てを追加', exact: true }).click();
  const saveParticipants = participantEditor.getByRole('button', { name: '割り当てを保存', exact: true });
  await expect(saveParticipants).toBeEnabled();
  checkpoint('presentation-participants-save');
  const [participantSave] = await Promise.all([observe(page, 'PUT', participantPath), saveParticipants.press('Enter')]);
  const assignedRoster = {
    versionNo: initialParticipants.versionNo + 1,
    assignments: [{ personRef: operator.userId, role: 'presenter' }],
  };
  expect(await readData(participantSave, 200)).toMatchObject(assignedRoster);
  // Self-assignment changes feedback access, which can clear this document's
  // roster. Reopen it under current authorization and confirm durable state.
  checkpoint('presentation-participants-reopen');
  expect(await reopenParticipantRosterAfterAuthorization()).toMatchObject(assignedRoster);
  await participantEditor.getByRole('button', { name: '割り当てを外す', exact: true }).click();
  await expect(saveParticipants).toBeEnabled();
  checkpoint('presentation-participants-remove');
  const [participantRemoval] = await Promise.all([observe(page, 'PUT', participantPath), saveParticipants.press('Enter')]);
  const emptyRoster = {
    versionNo: initialParticipants.versionNo + 2,
    assignments: [],
  };
  expect(await readData(participantRemoval, 200)).toMatchObject(emptyRoster);
  checkpoint('presentation-participants-verify-removal');
  expect(await reopenParticipantRosterAfterAuthorization()).toMatchObject(emptyRoster);
  await participantEditor.getByRole('button', { name: '編集を閉じる', exact: true }).click();
  await page.goto(eventManagementUrl, { waitUntil: 'domcontentloaded' });

  await page.getByTestId('aq-campaign').selectOption(linked.id);
  await page.getByTestId('aq-target').selectOption(target.id);
  await page.getByTestId('aq-edit-target-questions').press('Enter');
  await expect(page.locator('#aq-management-questions')).toBeFocused();
  await expect(page.getByText('発表の設問を読み込みました。', { exact: true })).toBeVisible();
  const questions = page.getByTestId('aq-question-drop-list');
  await expect(questions.locator('app-aq-draft-question-card')).toHaveCount(0);
  await page.getByRole('textbox', { name: '質問文', exact: true }).fill('Presentation question');
  await page.getByRole('button', { name: '設問を追加', exact: true }).click();
  await expect(questions.locator('app-aq-draft-question-card')).toHaveCount(1);
  await editWithKeyboard(questions.locator('app-aq-common-question-row'), 'Presentation supplemental review',
    () => openQuestionProperties(page.getByTestId('aq-event-editor'), 1));

  checkpoint('presentation-draft');
  const targetPath = `${core}/survey-targets/${target.id}`;
  const saveSupplemental = page.getByTestId('aq-save-question-draft');
  await expect(saveSupplemental).toBeEnabled();
  const targetSave = observe(page, 'PUT', targetPath + '/question-draft');
  await saveSupplemental.press('Enter');
  const supplementalDraft = await readData<{ revision: number }>(await targetSave, 200);
  await page.getByTestId('aq-event-editor').getByRole('button', { name: '公開管理', exact: true }).click();
  const publishSupplemental = page.getByTestId('aq-publish-target');
  await expect(publishSupplemental).toBeVisible();
  await expect(publishSupplemental).toBeEnabled();
  const supplementalPublish = observe(page, 'POST', targetPath + '/question-set-versions');
  await publishSupplemental.press('Enter');
  const supplementalResponse = await supplementalPublish;
  const supplementalVersion = await readData<{ id: string }>(supplementalResponse, 201);
  expect(supplementalResponse.request().postDataJSON()).toMatchObject({
    action: 'publish', expectedDraftRevision: supplementalDraft.revision,
  });
  const persisted = await page.request.get(targetPath + '/question-set-versions/' + supplementalVersion.id);
  expect(persisted.status()).toBe(200);
  const { data: savedSupplemental } = await persisted.json();
  expect(savedSupplemental.fields).toMatchObject([
    { label: 'Presentation supplemental review', constraints: { minLength: 3 } },
  ]);

  checkpoint('managed-survey-archive');
  const selectedForm = page.getByTestId('aq-common-form');
  await selectedForm.selectOption(eventForm.id);
  const lifecycle = page.locator('app-aq-project-form-lifecycle');
  const archiveName = 'アンケートをアーカイブ';
  const archive = lifecycle.getByRole('button', { name: archiveName, exact: true }).and(lifecycle.locator('[aria-haspopup="dialog"]'));
  const archiveReview = lifecycle.getByRole('dialog', { name: archiveName + ' · ' + eventTitle, exact: true });
  await archive.press('Enter');
  await expect(archiveReview.getByRole('button', { name: 'キャンセル', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(archiveReview).toBeHidden();
  await expect(archive).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(archiveReview.getByRole('button', { name: archiveName, exact: true })).toBeFocused();
  const lifecyclePath = `${core}/events/${eventId}/forms/${eventForm.id}/lifecycle`;
  const [archived] = await Promise.all([
    observe(page, 'PATCH', lifecyclePath),
    page.keyboard.press('Enter'),
  ]);
  expect(await readData<boolean>(archived, 200)).toBe(true);
  expect(archived.request().postDataJSON()).toMatchObject({ state: 'archived', expectedRevision: expect.any(String) });
  const catalogueOption = selectedForm.locator(`option[value="${eventForm.id}"]`);
  await expect(catalogueOption).toHaveCount(0);

  checkpoint('managed-survey-restore');
  const summary = lifecycle.locator('summary').filter({ hasText: 'アーカイブ済みプロジェクト・グループアンケート' });
  await summary.press('Enter');
  const restoreName = 'アンケートを復元';
  const restore = lifecycle.getByRole('listitem').filter({ hasText: eventTitle })
    .getByRole('button', { name: restoreName, exact: true });
  await restore.press('Enter');
  const restoreReview = lifecycle.getByRole('dialog', { name: restoreName + ' · ' + eventTitle, exact: true });
  await expect(restoreReview).toHaveAccessibleDescription('このアンケートを復元しますか？キャンペーンは停止したままです。');
  await expect(restoreReview.getByRole('button', { name: 'キャンセル', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(restoreReview.getByRole('button', { name: restoreName, exact: true })).toBeFocused();
  const [restored] = await Promise.all([
    observe(page, 'PATCH', lifecyclePath),
    page.keyboard.press('Enter'),
  ]);
  expect(await readData<boolean>(restored, 200)).toBe(true);
  expect(restored.request().postDataJSON()).toMatchObject({ state: 'active', expectedRevision: expect.any(String) });
  expect(restored.request().postDataJSON().expectedRevision).not.toBe(archived.request().postDataJSON().expectedRevision);
  await expect(restoreReview).toBeHidden();
  await expect(catalogueOption).toHaveCount(1);

  const groupEventId = fixture('GROUP_EVENT_ID');
  const groupId = fixture('SURVEY_GROUP_ID');
  await page.goto(`/app/aq/manage/${groupEventId}/evaluation-forms`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('realtime-connection-state')).toHaveText('Realtime updates connected.');
  checkpoint('group-survey-create-from-event');
  await page.getByTestId('aq-form-create-owner').selectOption('group');
  const groupTitle = 'Synthetic linked Group survey ' + suffix;
  await page.getByRole('textbox', { name: '新しいフォーム名', exact: true }).fill(groupTitle);
  const [eventGroupCreated] = await Promise.all([
    observe(page, 'POST', formPath),
    page.getByRole('button', { name: '共通フォームを追加', exact: true }).click(),
  ]);
  expect(eventGroupCreated.request().postDataJSON()).toMatchObject({
    owner: { scopeType: 'group', scopeId: groupId }, purpose: 'survey', title: groupTitle,
  });
  const groupSurvey = await readData<{ id: string }>(eventGroupCreated, 201);
  const groupLifecyclePath = `${core}/events/${groupEventId}/forms/${groupSurvey.id}/lifecycle`;
  const groupOption = selectedForm.locator(`option[value="${groupSurvey.id}"]`);
  await expect(groupOption).toHaveCount(1);
  await selectedForm.selectOption(groupSurvey.id);
  await expect(selectedForm).toHaveValue(groupSurvey.id);

  checkpoint('group-survey-archive');
  await expect(archive).toBeEnabled();
  await archive.focus();
  try {
    await expect(archive).toBeFocused();
  } catch (cause) {
    const state = await archive.evaluateAll(elements => {
      if (elements.length === 0) return 'missing';
      if (elements.length !== 1) return 'ambiguous';
      const [button] = elements;
      if (button.matches(':disabled, [aria-disabled="true"]')) return 'disabled';
      return button === button.ownerDocument.activeElement ? 'focused' : 'unfocused';
    }).catch(() => 'unavailable');
    checkpoint('group-survey-archive-focus-' + state);
    throw cause;
  }
  checkpoint('group-survey-archive-dialog-open');
  await page.keyboard.press('Enter');
  const groupArchiveReview = lifecycle.getByRole('dialog', { name: archiveName + ' · ' + groupTitle, exact: true });
  await expect(groupArchiveReview).toBeVisible();
  checkpoint('group-survey-archive-cancel-focus');
  await expect(groupArchiveReview.getByRole('button', { name: 'キャンセル', exact: true })).toBeFocused();
  checkpoint('group-survey-archive-confirm-focus');
  await page.keyboard.press('Tab');
  try {
    await expect(groupArchiveReview.getByRole('button', { name: archiveName, exact: true })).toBeFocused();
  } catch (cause) {
    const observation = await lifecycle.locator('dialog').evaluateAll(dialogs => {
      const [dialog] = dialogs;
      if (dialogs.length !== 1 || !(dialog instanceof HTMLDialogElement)) return 'unavailable';
      if (!dialog.open) return 'closed';
      return dialog.contains(dialog.ownerDocument.activeElement) ? 'inside' : 'outside';
    }).catch(() => 'unavailable');
    checkpoint('group-survey-archive-confirm-focus-' + observation);
    throw cause;
  }
  checkpoint('group-survey-archive-receipt');
  const [groupArchived] = await Promise.all([
    observe(page, 'PATCH', groupLifecyclePath),
    page.keyboard.press('Enter'),
  ]);
  expect(await readData<boolean>(groupArchived, 200)).toBe(true);
  await expect(groupOption).toHaveCount(0);

  checkpoint('group-survey-restore');
  await expect(selectedForm).toBeEnabled();
  if (!await summary.evaluate(element => (element.parentElement as HTMLDetailsElement).open)) {
    await summary.focus();
    await expect(summary).toBeFocused();
    const [archivedCatalogue] = await Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        return response.request().method() === 'GET' && url.pathname === formPath &&
          url.searchParams.get('eventId') === groupEventId && url.searchParams.get('state') === 'archived';
      }, { timeout: 25_000 }),
      page.keyboard.press('Enter'),
    ]);
    const archived = await readData<{ items: { id: string }[] }>(archivedCatalogue, 200);
    expect(archived.items).toContainEqual(expect.objectContaining({ id: groupSurvey.id }));
  }
  const groupRestore = lifecycle.getByRole('listitem').filter({ hasText: groupTitle })
    .getByRole('button', { name: restoreName, exact: true });
  await expect(groupRestore).toBeEnabled();
  await groupRestore.focus();
  try {
    await expect(groupRestore).toBeFocused();
  } catch (cause) {
    const state = await groupRestore.evaluateAll(buttons => {
      if (buttons.length === 0) return 'missing';
      if (buttons.length !== 1) return 'ambiguous';
      const [button] = buttons;
      const { activeElement, body, documentElement } = button.ownerDocument;
      if (activeElement === button) return 'focused';
      if (button.matches(':disabled')) return 'disabled';
      if (activeElement === button.closest('details')?.querySelector(':scope > summary')) return 'archive-summary';
      if (activeElement?.closest('dialog[open]')) return 'dialog';
      if (!activeElement || activeElement === body || activeElement === documentElement) return 'document';
      return 'other';
    }).catch(() => 'unavailable');
    checkpoint('group-survey-restore-focus-' + state);
    throw cause;
  }
  await page.keyboard.press('Enter');
  const groupRestoreReview = lifecycle.getByRole('dialog', { name: restoreName + ' · ' + groupTitle, exact: true });
  await expect(groupRestoreReview).toBeVisible();
  await expect(groupRestoreReview.getByRole('button', { name: 'キャンセル', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(groupRestoreReview.getByRole('button', { name: restoreName, exact: true })).toBeFocused();
  const [groupRestored] = await Promise.all([
    observe(page, 'PATCH', groupLifecyclePath),
    page.keyboard.press('Enter'),
  ]);
  expect(await readData<boolean>(groupRestored, 200)).toBe(true);
  await expect(groupOption).toHaveCount(1);
});

test('authors standalone Project and Group surveys and manages Group history and archives', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  const workspaceId = fixture('WORKSPACE_ID');
  const projectId = fixture('EVENT_PROJECT_ID');
  const groupId = fixture('SURVEY_GROUP_ID');
  const suffix = randomUUID();
  const projectTitle = 'Synthetic standalone Project survey ' + suffix;
  const groupTitle = 'Synthetic standalone Group survey ' + suffix;
  await loginViaApi(page.request, credentials('SYNTHETIC'));
  await expect.poll(async () => {
    const response = await page.request.get('/internal/browser-smoke/authorization-outbox');
    expect(response.status()).toBe(200);
    return (await response.json() as { isSettled: boolean }).isSettled;
  }, { timeout: 15_000 }).toBe(true);
  const workspaceSubscribed = workspaceRealtimeReady(page, workspaceId);

  checkpoint('standalone-project-survey-create');
  await page.goto(`/app/workspaces/${workspaceId}/survey-forms`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('realtime-connection-state')).toHaveText('Realtime updates connected.');
  await page.goto(`/app/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('project-surveys').click();
  await expect(page).toHaveURL(new RegExp(`/workspaces/${workspaceId}/scoped-surveys/project/${projectId}$`));
  const createProjectForm = page.getByTestId('aq-scoped-survey-create');
  await createProjectForm.getByRole('textbox', { name: 'タイトル' }).fill(projectTitle);
  const [projectCreated] = await Promise.all([
    observe(page, 'POST', formPath),
    createProjectForm.getByRole('button', { name: 'アンケートの下書きを作成' }).click(),
  ]);
  expect(projectCreated.request().postDataJSON()).toMatchObject({
    owner: { scopeType: 'project', scopeId: projectId }, purpose: 'survey', title: projectTitle,
  });
  const projectSurvey = await readData<{ id: string }>(projectCreated, 201);
  const projectEditor = page.locator('app-aq-workspace-draft-editor');
  await expect(projectEditor.getByRole('heading', { name: projectTitle, exact: true })).toBeVisible();
  await projectEditor.locator('.aq-editor-heading').getByRole('button').click();
  await expect(page.getByRole('heading', { name: projectTitle, exact: true })).toBeVisible();

  checkpoint('group-survey-create-from-forms-home');
  await page.getByRole('link', { name: 'フォームホーム', exact: true }).click();
  await page.getByTestId('aq-scoped-surveys').click();
  const owner = page.getByTestId('aq-scoped-survey-owner');
  await expect(owner.locator(`option[value="${projectId}"]`)).toHaveText(/\S+/);
  await page.getByRole('combobox', { name: 'アンケートの所有範囲' }).selectOption('group');
  await expect(owner.locator(`option[value="${groupId}"]`)).toHaveCount(1);
  await owner.selectOption(groupId);
  const createGroupForm = page.getByTestId('aq-scoped-survey-create');
  await createGroupForm.getByRole('textbox', { name: 'タイトル' }).fill(groupTitle);
  const [groupCreated] = await Promise.all([
    observe(page, 'POST', formPath),
    createGroupForm.getByRole('button', { name: 'アンケートの下書きを作成' }).click(),
  ]);
  expect(groupCreated.request().postDataJSON()).toMatchObject({
    owner: { scopeType: 'group', scopeId: groupId }, purpose: 'survey', title: groupTitle,
  });
  const groupSurvey = await readData<{ id: string }>(groupCreated, 201);
  const groupEditor = page.locator('app-aq-workspace-draft-editor');
  await expect(groupEditor.getByRole('heading', { name: groupTitle })).toBeVisible();
  await groupEditor.getByRole('button', { name: '自由記述の設問を追加', exact: true }).click();
  const groupQuestion = 'How could the Group improve?';
  await groupEditor.getByRole('textbox', { name: '設問 1', exact: true }).fill(groupQuestion);
  const savedGroupDraft = await readSavedWorkspaceDraft(page, groupSurvey.id);
  expect(savedGroupDraft.questions[0].field.label).toBe(groupQuestion);
  await groupEditor.locator('.aq-editor-heading').getByRole('button').click();
  const groupRow = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: groupTitle, exact: true }) });
  await expect(groupRow).toBeVisible();
  const groupHistory = observe(page, 'GET', `${formPath}/${groupSurvey.id}/history`);
  await groupRow.getByRole('button', { name: 'フォームの履歴 · ' + groupTitle, exact: true }).click();
  expect((await readData<{ items: unknown[] }>(await groupHistory, 200)).items.length).toBeGreaterThan(0);
  checkpoint('standalone-group-survey-lifecycle');
  const scopedLifecyclePath = `${core}/workspaces/${workspaceId}/scoped-survey-forms/${groupSurvey.id}/lifecycle`;
  const standaloneArchive = 'アンケートをアーカイブ';
  const standaloneRestore = 'アンケートを復元';
  const archiveTrigger = groupRow.getByRole('button', { name: standaloneArchive + ' · ' + groupTitle, exact: true });
  const standaloneArchiveReview = page.getByRole('dialog', { name: standaloneArchive + ' · ' + groupTitle, exact: true });
  const cataloguePath = `${core}/workspaces/${workspaceId}/scoped-survey-forms`;
  const projectCatalogue = await page.request.get(cataloguePath, {
    params: { ownerType: 'project', ownerId: projectId, state: 'active' },
  });
  const { items: projectForms } = await readData<{ items: { id: string; lifecycleRevision: string }[] }>(projectCatalogue, 200);
  const projectForm = projectForms.find(form => form.id === projectSurvey.id);
  if (!projectForm?.lifecycleRevision) throw new Error('Expected a lifecycle revision for the newly created Project survey');
  const isGroupCatalogue = (url: URL) => url.pathname === cataloguePath &&
    url.searchParams.get('ownerId') === groupId && url.searchParams.get('state') === 'active';
  checkpoint('standalone-group-workspace-realtime-ready');
  await expect.poll(workspaceSubscribed, { timeout: 15_000 }).toBe(true);
  let releaseCatalogue!: () => void;
  const heldCatalogue = new Promise<void>(resolve => { releaseCatalogue = resolve; });
  await page.route(isGroupCatalogue, async route => {
    await heldCatalogue;
    await route.continue();
  }, { times: 1 });
  try {
    await archiveTrigger.focus();
    await expect(archiveTrigger).toBeFocused();
    const groupRefresh = page.waitForRequest(request => isGroupCatalogue(new URL(request.url())), { timeout: 15_000 });
    checkpoint('standalone-group-catalogue-refresh');
    const [projectArchived] = await Promise.all([
      csrfAwareRequest(page.request, 'PATCH', `${cataloguePath}/${projectForm.id}/lifecycle`, {
        data: { state: 'archived', expectedRevision: projectForm.lifecycleRevision },
      }),
      groupRefresh,
    ]);
    expect(await readData<boolean>(projectArchived, 200)).toBe(true);
    checkpoint('standalone-group-focus-during-refresh');
    await expect(archiveTrigger).toBeFocused();
    await expect(groupRow.getByRole('button', { name: 'エディターを開く · ' + groupTitle, exact: true })).toBeDisabled();
    await expect(groupRow.getByRole('button', { name: 'フォームの履歴 · ' + groupTitle, exact: true })).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(standaloneArchiveReview.getByRole('button', { name: 'キャンセル', exact: true })).toBeFocused();
    await expect(standaloneArchiveReview.getByRole('button', { name: standaloneArchive, exact: true })).toBeDisabled();
  } finally {
    releaseCatalogue();
  }
  checkpoint('standalone-group-survey-lifecycle');
  await expect(standaloneArchiveReview.getByRole('button', { name: standaloneArchive, exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(standaloneArchiveReview).not.toBeVisible();
  await expect(archiveTrigger).toBeFocused();
  await archiveTrigger.press('Enter');
  await expect(standaloneArchiveReview).toBeVisible();
  const [archivedStandalone] = await Promise.all([
    observe(page, 'PATCH', scopedLifecyclePath),
    standaloneArchiveReview.getByRole('button', { name: standaloneArchive, exact: true }).click(),
  ]);
  expect(await readData<boolean>(archivedStandalone, 200)).toBe(true);
  await expect(groupRow).toHaveCount(0);
  await page.getByRole('combobox', { name: '表示するステータス' }).selectOption('archived');
  await groupRow.getByRole('button', { name: standaloneRestore + ' · ' + groupTitle, exact: true }).click();
  const standaloneRestoreReview = page.getByRole('dialog', { name: standaloneRestore + ' · ' + groupTitle, exact: true });
  const [restoredStandalone] = await Promise.all([
    observe(page, 'PATCH', scopedLifecyclePath),
    standaloneRestoreReview.getByRole('button', { name: standaloneRestore, exact: true }).click(),
  ]);
  expect(await readData<boolean>(restoredStandalone, 200)).toBe(true);
  expect(restoredStandalone.request().postDataJSON().expectedRevision)
    .not.toBe(archivedStandalone.request().postDataJSON().expectedRevision);
  await expect(groupRow).toHaveCount(0);
});

test('reschedules an Event and reorders its presentation agenda', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  checkpoint('agenda-seed');
  await loginViaApi(page.request, credentials('SYNTHETIC'));
  const now = Date.now();
  const title = 'Synthetic schedule ' + randomUUID();
  const created = await csrfAwareRequest(page.request, 'POST', '/api/events', {
    data: {
      projectId: fixture('EVENT_PROJECT_ID'), title, status: 1,
      startsAt: new Date(now - 30 * 60_000).toISOString(),
      endsAt: new Date(now + 4 * 60 * 60_000).toISOString(),
    },
  });
  expect(created.status()).toBe(200);
  const event = await created.json() as { id: string };
  const presentations = core + '/events/' + event.id + '/presentations';
  async function addPresentation(name: string, start: number): Promise<string> {
    const response = await csrfAwareRequest(page.request, 'POST', presentations, {
      data: { schedule: { title: name, venue: 'Hall', startAt: new Date(start).toISOString(),
        endAt: new Date(start + 20 * 60_000).toISOString() } },
    });
    expect(response.status()).toBe(201);
    return (await response.json() as { data: { presentation: { id: string } } }).data.presentation.id;
  }
  await addPresentation('Later session', now + 90 * 60_000);
  const first = await addPresentation('Earlier session', now + 30 * 60_000);

  checkpoint('agenda-open');
  await page.goto('/app/aq/manage/' + event.id);
  await page.getByRole('link', { name: 'スケジュール', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/aq/manage/' + event.id + '/schedule$'));
  await expect(page.getByRole('heading', { name: 'イベントスケジュール', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '発表スケジュール' })).toBeVisible();
  const agenda = page.locator('section[aria-labelledby="aq-schedule-agenda"]');
  await expect(agenda.getByRole('heading', { level: 3 })).toHaveText(['Earlier session', 'Later session']);

  checkpoint('agenda-event-dates');
  await page.getByRole('button', { name: '開催日時を変更', exact: true }).click();
  const eventDates = page.getByRole('region', { name: 'イベントの開催日時' });
  const eventEnd = new Date(now + 5 * 60 * 60_000).toISOString().slice(0, 16);
  await eventDates.getByLabel('終了日時（UTC）').fill(eventEnd);
  const savedEvent = observe(page, 'PATCH', '/api/events/' + event.id);
  await eventDates.getByRole('button', { name: '開催日時を保存' }).click();
  expect((await savedEvent).status()).toBe(200);
  await expect(page.getByRole('status').filter({ hasText: 'イベントの開催日時を保存しました。' })).toBeVisible();

  checkpoint('agenda-presentation-dates');
  await agenda.getByRole('button', { name: '発表日時を変更 · Earlier session' }).click();
  const editing = agenda.getByRole('group', { name: '発表日時を変更', exact: true });
  const lateStart = new Date(now + 120 * 60_000).toISOString().slice(0, 16);
  const lateEnd = new Date(now + 140 * 60_000).toISOString().slice(0, 16);
  await editing.getByLabel('開始日時（協定世界時 UTC）').fill(lateStart);
  await editing.getByLabel('終了日時（協定世界時 UTC）').fill(lateEnd);
  await editing.getByLabel('会場').fill('Updated Hall');
  const savedPresentation = observe(page, 'PATCH', presentations + '/' + first);
  await editing.getByRole('button', { name: '変更を保存' }).click();
  expect((await savedPresentation).status()).toBe(200);
  await expect(agenda.getByRole('heading', { level: 3 })).toHaveText(['Later session', 'Earlier session']);
  checkpoint('agenda-reload');
  const reloadedEvent = observe(page, 'GET', '/api/events/' + event.id);
  const reloadedAgenda = observe(page, 'GET', presentations);
  await page.reload();
  const [eventResponse, agendaResponse] = await Promise.all([reloadedEvent, reloadedAgenda]);
  expect(eventResponse.status()).toBe(200);
  expect(new URL(agendaResponse.url()).searchParams.get('order')).toBe('schedule');
  const persisted = await readData<{ items: { presentation: { title: string; venue: string } }[] }>(agendaResponse, 200);
  expect(persisted.items.map(item => item.presentation.title)).toEqual(['Later session', 'Earlier session']);
  await expect(agenda.getByRole('heading', { level: 3 })).toHaveText(['Later session', 'Earlier session']);
  await expect(agenda.getByText('Updated Hall', { exact: true })).toBeVisible();

  checkpoint('agenda-presentation-detail');
  const presentationPath = presentations + '/' + first;
  const opening = observe(page, 'GET', presentationPath);
  await agenda.getByRole('link', { name: 'Earlier session', exact: true }).click();
  expect((await opening).status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Earlier session' })).toBeVisible();
  await page.getByRole('button', { name: '発表名を変更', exact: true }).click();
  await page.getByRole('textbox', { name: '発表名', exact: true }).fill('Updated presentation title');
  const renamed = observe(page, 'PATCH', presentationPath);
  await page.getByRole('button', { name: '変更を保存', exact: true }).click();
  expect((await renamed).status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Updated presentation title' })).toBeVisible();

  checkpoint('agenda-participants');
  const participantPath = core + '/presentations/' + first + '/participants';
  const assignments = observe(page, 'GET', participantPath);
  await page.getByRole('button', { name: '参加者を割り当てる', exact: true }).click();
  expect((await assignments).status()).toBe(200);
  const people = page.getByTestId('aq-participant-person');
  const member = await people.locator('option:not([value=""])').first().getAttribute('value');
  expect(member).toBeTruthy();
  await people.selectOption(member!);
  await page.getByTestId('aq-add-participant').click();
  const assigning = observe(page, 'PUT', participantPath);
  await page.getByTestId('aq-save-participants').click();
  const saved = await readData<{ assignments: { personRef: string; role: string }[] }>(await assigning, 200);
  expect(saved.assignments).toEqual([{ personRef: member, role: 'presenter' }]);

  checkpoint('agenda-catalogue-search');
  await page.getByRole('link', { name: '発表', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/aq/manage/' + event.id + '/presentations$'));
  await expect(page.getByRole('heading', { level: 1, name: '発表', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Updated presentation title' })).toBeVisible();
  await expect(page.getByText('開催予定', { exact: true })).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'フィードバックを開く · Updated presentation title' }))
    .toHaveAttribute('href', '/app/aq/feedback/' + first);

  checkpoint('agenda-catalogue-search-command');
  const searchBox = page.getByRole('searchbox', { name: '発表名または会場' });
  await searchBox.fill('Updated Hall');
  await expect(searchBox).toHaveValue('Updated Hall');
  const searching = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === 'GET' && url.pathname === presentations &&
      url.searchParams.get('search') === 'Updated Hall';
  }, { timeout: 25_000 });
  await page.getByRole('button', { name: '検索', exact: true }).click();
  const searched = await searching;
  expect(searched.status()).toBe(200);
  expect(new URL(searched.url()).searchParams.get('search')).toBe('Updated Hall');
  await expect(page.getByRole('heading', { level: 2, name: 'Later session' })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2, name: 'Updated presentation title' })).toBeVisible();
  await page.getByRole('button', { name: '検索を解除' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Later session' })).toBeVisible();

  checkpoint('agenda-catalogue-create');
  const adding = page.getByRole('region', { name: '発表を追加', exact: true });
  const create = adding.getByRole('button', { name: '発表を追加', exact: true });
  await expect(create).toBeEnabled();
  const catalogueTitle = adding.getByRole('textbox', { name: '発表名', exact: true });
  const catalogueVenue = adding.getByRole('textbox', { name: '会場', exact: true });
  await catalogueTitle.fill('Catalogue session');
  await catalogueVenue.fill('Catalogue Hall');
  const [localStart, localEnd] = await page.evaluate(instants => instants.map(at =>
    new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16)),
  [now + 150 * 60_000, now + 170 * 60_000]);
  const catalogueStart = adding.getByLabel('開始日時（この端末の時間帯）');
  const catalogueEnd = adding.getByLabel('終了日時（この端末の時間帯）');
  await catalogueStart.fill(localStart);
  await catalogueEnd.fill(localEnd);
  await expect(catalogueTitle).toHaveValue('Catalogue session');
  await expect(catalogueVenue).toHaveValue('Catalogue Hall');
  await expect(catalogueStart).toHaveValue(localStart);
  await expect(catalogueEnd).toHaveValue(localEnd);
  await expect.poll(() => adding.locator('form').evaluate(form => (form as HTMLFormElement).checkValidity())).toBe(true);
  checkpoint('agenda-catalogue-create-command');
  const [creating] = await Promise.all([observe(page, 'POST', presentations), create.click()]);
  const { presentation: cataloguePresentation } = await readData<{
    presentation: { id: string; title: string; venue: string; startAt: string; endAt: string };
  }>(creating, 201);
  expect(cataloguePresentation).toMatchObject({ title: 'Catalogue session', venue: 'Catalogue Hall' });
  expect(Date.parse(cataloguePresentation.startAt)).toBe(Math.floor((now + 150 * 60_000) / 60_000) * 60_000);
  expect(Date.parse(cataloguePresentation.endAt)).toBe(Math.floor((now + 170 * 60_000) / 60_000) * 60_000);
  const catalogueLink = page.getByRole('link', { name: '発表の詳細 · Catalogue session', exact: true });
  await expect(catalogueLink).toBeVisible();
  await catalogueLink.click();
  await expect(page).toHaveURL(new RegExp('/presentations/' + cataloguePresentation.id + '$'));
  await expect(page.getByRole('heading', { level: 1, name: 'Catalogue session', exact: true })).toBeVisible();
});

test('publishes reviewed Event branching and submits both pinned respondent paths with a revocable header', async ({ page, browser, browserName }, testInfo) => {
  test.setTimeout(120_000);
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  const eventId = fixture('EVENT_ID');
  const eventPath = core + '/events/' + eventId;
  const title = 'Synthetic reviewed branches ' + randomUUID();
  checkpoint('event-branch-authenticate');
  await loginViaApi(page.request, credentials('SYNTHETIC'));
  await openEventReception(page, eventId);

  async function write<T>(method: string, path: string, data: unknown, expected: number, onResponse?: () => void): Promise<T> {
    const response = await csrfAwareRequest(page.request, method, path, { data });
    onResponse?.();
    expect(response.status(), method + ' ' + path).toBe(expected);
    return (await response.json() as { data: T }).data;
  }

  checkpoint('event-branch-seed');
  const form = await write<{ id: string; versionNo: number }>('POST', formPath, {
    owner: { scopeType: 'project', scopeId: fixture('EVENT_PROJECT_ID') }, purpose: 'survey', title,
  }, 201);
  const route = formPath + '/' + form.id;
  const fields = [{
    fieldKey: 'route', label: 'Continue to the follow-up?', type: 'boolean', required: true,
    constraints: { section: { sectionKey: 'branch-start', label: 'Start' } },
  }];
  checkpoint('event-branch-seed-common-version');
  const common = await write<{ id: string; versionNo: number }>('POST', route + '/versions',
    { expectedVersionNo: form.versionNo, action: 'publish', fields }, 201);
  const rules = [{
    fieldKey: 'route', transitions: [{
      condition: { kind: 'comparison', fieldKey: 'route', comparison: 'equal', operand: false },
      destination: { kind: 'complete' },
    }],
  }];
  checkpoint('event-branch-seed-draft');
  const draft = await write<{ revision: number }>('PUT', route + '/question-draft',
    { expectedVersionNo: 0, fields, branch: { rules } }, 200);
  checkpoint('event-branch-seed-review-snapshot');
  const snapshot = await write<{ id: string; digest: string }>('POST', route + '/branch-review-snapshots',
    { expectedDraftRevision: draft.revision }, 200);
  checkpoint('event-branch-seed-graph');
  const graph = await write<{ id: string }>('POST', route + '/versions/' + common.id + '/branch-graphs', {
    expectedFormVersionNo: common.versionNo + 1, expectedDraftRevision: draft.revision,
    snapshotId: snapshot.id, snapshotDigest: snapshot.digest,
  }, 200);

  const now = Date.now();
  checkpoint('event-branch-seed-presentation');
  const presentation = await write<{ presentation: { id: string } }>('POST', eventPath + '/presentations', {
    schedule: { title, startAt: new Date(now).toISOString(), endAt: new Date(now + 60_000).toISOString() },
  }, 201);
  checkpoint('event-branch-seed-campaign');
  const campaign = await write<{ id: string; versionNo: number }>('POST', eventPath + '/survey-campaigns',
    { formDefinitionId: form.id }, 201);
  const campaignPath = core + '/survey-campaigns/' + campaign.id;
  checkpoint('event-branch-seed-target');
  const target = await write<{ id: string; versionNo: number; surveyEntryRef: string }>('POST', campaignPath + '/targets', {
    presentationId: presentation.presentation.id, commonVersionId: common.id, settings: { enabled: true, resultsStopped: false },
  }, 201);
  const targetPath = core + '/survey-targets/' + target.id;
  const followUp = 'Required presentation follow-up';
  checkpoint('event-branch-seed-follow-up');
  await write('POST', targetPath + '/question-set-versions', {
    expectedVersionNo: target.versionNo, action: 'publish', fields: [{
      fieldKey: 'follow-up', label: followUp, type: 'text', required: true,
      constraints: { section: { sectionKey: 'branch-follow-up', label: 'Follow-up' } },
    }],
  }, 201, () => checkpoint('event-branch-seed-follow-up-response'));
  checkpoint('event-branch-seed-campaign-publish');
  await write('PATCH', campaignPath, { expectedVersionNo: campaign.versionNo, enabled: true, published: true }, 200);

  checkpoint('event-branch-seed-editor-reload');
  await page.reload();
  checkpoint('event-branch-seed-editor-setup');
  await page.getByTestId('aq-campaign').selectOption(campaign.id);
  await page.getByTestId('aq-target').selectOption(target.id);
  await page.getByTestId('aq-edit-target-questions').click();
  await page.getByTestId('aq-event-editor').getByRole('button', { name: '分岐', exact: true }).click();
  const review = page.getByTestId('aq-target-branch-review');
  await review.locator('summary').click();
  await review.getByRole('button', { name: '関連付け済みの分岐グラフを読み込む', exact: true }).click();
  await review.getByRole('button', { name: /分岐グラフをプレビュー/ }).click();
  const previewPath = targetPath + '/branch-review-composition';
  const matchesPreview = (request: Request) => request.method() === 'POST' && new URL(request.url()).pathname === previewPath;
  const onPreviewRequest = (request: Request) => {
    if (matchesPreview(request)) checkpoint('event-branch-preview-dispatched');
  };
  const onPreviewResponse = (response: Response) => {
    if (matchesPreview(response.request())) checkpoint('event-branch-preview-response');
  };
  checkpoint('event-branch-preview-command');
  page.on('request', onPreviewRequest);
  page.on('response', onPreviewResponse);
  try {
    await review.getByRole('button', { name: 'この構成をプレビュー', exact: true }).click();
    await expect(review.getByRole('heading', { name: 'レビュー済みの分岐ルール' })).toBeVisible();
    await expect(review.getByText('追加設問へ進む', { exact: false })).toBeVisible();
  } finally {
    page.off('request', onPreviewRequest);
    page.off('response', onPreviewResponse);
  }
  checkpoint('event-branch-publication');
  const publish = review.getByRole('button', { name: 'レビュー済みの分岐を公開する', exact: true });
  await expect(publish).toBeDisabled();
  await review.getByRole('checkbox', { name: 'レビューしたルールをこの発表の回答者に公開します。' }).check();
  const publishing = observe(page, 'POST', targetPath + '/branch-publication');
  await publish.click();
  const published = await readData<{ branchGraphVersionId: string; schemaDigest: string }>(await publishing, 201);
  expect(published.branchGraphVersionId).toBe(graph.id);

  await page.getByTestId('aq-target').selectOption(target.id);
  await page.getByTestId('aq-edit-target-questions').click();
  await page.getByTestId('aq-event-editor').getByRole('button', { name: 'デザイン', exact: true }).click();
  checkpoint('event-branch-header-draft');
  const picker = page.locator('app-aq-design-image-picker');
  await picker.locator('summary').click();
  const uploaded = observe(page, 'POST', '/api/files');
  const sourceBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGNkYGhgwAaYsIoOWgkAaYgAkK2VydMAAAAASUVORK5CYII=', 'base64');
  await picker.getByLabel('ヘッダー画像をワークスペースのファイルにアップロード').setInputFiles({
    name: 'synthetic-event-header.png', mimeType: 'image/png', buffer: sourceBytes,
  });
  const uploadResponse = await uploaded;
  expect(uploadResponse.ok()).toBe(true);
  const { fileObjectId } = await uploadResponse.json() as { fileObjectId: string };
  const fileVersion = picker.getByRole('combobox', { name: 'ファイルの版', exact: true });
  await expect(fileVersion.locator('option').nth(1)).toHaveAttribute('value', fileObjectId);
  await fileVersion.selectOption(fileObjectId);
  await expect(picker.locator('img')).toBeVisible();
  await picker.getByRole('spinbutton', { name: '左', exact: true }).fill('25');
  await picker.getByRole('spinbutton', { name: '右', exact: true }).fill('25');
  const imageName = 'Synthetic Event header';
  await picker.getByLabel('代替テキスト', { exact: true }).fill(imageName);
  const headerDraftSave = observe(page, 'PUT', targetPath + '/question-draft');
  await picker.getByRole('button', { name: '下書きでこの画像を使用', exact: true }).click();
  await readData(await headerDraftSave, 200);
  checkpoint('event-branch-header-publication');
  const header = page.locator('app-aq-event-header-publication');
  await header.getByRole('button', { name: 'ヘッダー画像の公開内容を確認', exact: true }).click();
  await expect(header.getByRole('img', { name: imageName })).toBeVisible();
  const headerPublishing = observe(page, 'PUT', targetPath + '/header');
  await header.getByRole('button', { name: '確認したヘッダー画像を公開', exact: true }).click();
  const selectedHeader = await readData<{ headerImageRef: string }>(await headerPublishing, 200);
  const publicPath = '/api/v1/public/surveys/' + target.surveyEntryRef;
  const headerPath = publicPath + '/header/' + selectedHeader.headerImageRef;
  const respondentViewport = devices[browserName === 'webkit' ? 'iPhone 13' : 'Pixel 5'];

  for (const abandonFollowUp of [true, false]) {
    checkpoint(abandonFollowUp ? 'event-branch-short-response' : 'event-branch-long-response');
    const guest = await browser.newContext({ ...respondentViewport, baseURL: fixture('SYNTHETIC_ORIGIN'), locale: 'ja-JP' });
    try {
      const audience = await guest.newPage();
      const loading = observe(audience, 'GET', publicPath);
      const delivery = observe(audience, 'GET', headerPath);
      await audience.goto('/app/aq/surveys/' + target.surveyEntryRef, { waitUntil: 'domcontentloaded' });
      const loaded = await readData<{ schemaDigest: string; branchSnapshot: { version: number } }>(await loading, 200);
      expect(loaded.schemaDigest).toBe(published.schemaDigest);
      expect(loaded.branchSnapshot.version).toBe(1);
      const imageResponse = await delivery;
      expect(imageResponse.status()).toBe(200);
      expect(imageResponse.headers()['cache-control']).toContain('no-store');
      await expect(audience.getByRole('img', { name: imageName })).toBeVisible();
      await expect.poll(() => audience.getByRole('img', { name: imageName })
        .evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(4);
      expect((await guest.request.get('/api/files/' + fileObjectId + '/download')).status()).toBe(401);
      const first = audience.getByRole('group', { name: /Continue to the follow-up/ });
      await first.getByRole('radio').first().check();
      await audience.getByRole('button', { name: '次のページ', exact: true }).click();
      const answer = audience.getByRole('textbox', { name: followUp, exact: true });
      await answer.fill('Synthetic presentation response');
      if (abandonFollowUp) {
        await audience.getByRole('button', { name: '前のページ', exact: true }).click();
        await first.getByRole('radio').last().check();
        await expect(answer).toHaveCount(0);
      }
      const receipt = observe(audience, 'POST', publicPath + '/submissions');
      await audience.getByRole('button', { name: '送信', exact: true }).click();
      const accepted = await receipt;
      expect(accepted.status()).toBe(201);
      expect(accepted.request().postDataJSON()).toMatchObject({
        schemaDigest: published.schemaDigest,
        answers: abandonFollowUp ? [{ fieldKey: 'route', value: false }] : [
          { fieldKey: 'route', value: true }, { fieldKey: 'follow-up', value: 'Synthetic presentation response' },
        ],
      });
      await expect(audience.getByRole('status').filter({ hasText: '視聴者向けフォームの回答を受け付けました' })).toBeVisible();
    } finally {
      await guest.close();
    }
  }

  const get = async <T>(path: string): Promise<T> => {
    const response = await page.request.get(path);
    expect(response.status(), 'GET ' + path).toBe(200);
    return (await response.json() as { data: T }).data;
  };
  checkpoint('event-branch-prepare-replacement');
  const draftPath = route + '/question-draft';
  const revisedTitle = 'Continue to the revised follow-up?';
  const revisedFields = [{ ...fields[0], label: revisedTitle }];
  const oldDraft = await get<{ revision: number }>(draftPath);
  const preparedCommon = await write<{ revision: number }>('PUT', draftPath,
    { expectedVersionNo: oldDraft.revision, fields: revisedFields, branch: { rules: null } }, 200);
  const nextCommon = await write<{ id: string; versionNo: number }>('POST', route + '/versions', {
    expectedVersionNo: common.versionNo + 1, action: 'publish', expectedDraftRevision: preparedCommon.revision,
    changeReason: 'Clarify the branching question',
    compatibility: [{ previousFieldKey: 'route', fieldKey: 'route' }],
  }, 201);
  const afterCommon = await get<{ revision: number }>(draftPath);
  const savedRules = await write<{ revision: number }>('PUT', draftPath,
    { expectedVersionNo: afterCommon.revision, fields: revisedFields, branch: { rules } }, 200);
  const nextSnapshot = await write<{ id: string; digest: string }>('POST', route + '/branch-review-snapshots',
    { expectedDraftRevision: savedRules.revision }, 200);
  const nextGraph = await write<{ id: string }>('POST', route + '/versions/' + nextCommon.id + '/branch-graphs', {
    expectedFormVersionNo: nextCommon.versionNo + 1, expectedDraftRevision: savedRules.revision,
    snapshotId: nextSnapshot.id, snapshotDigest: nextSnapshot.digest,
  }, 200);

  const revisedFollowUp = 'Revised presentation follow-up';
  const targetDraftPath = targetPath + '/question-draft';
  const targetDraft = await get<{ revision: number }>(targetDraftPath);
  const preparedTarget = await write<{ revision: number }>('PUT', targetDraftPath, {
    expectedVersionNo: targetDraft.revision,
    fields: [{ fieldKey: 'follow-up', label: revisedFollowUp, type: 'text', required: true,
      constraints: { section: { sectionKey: 'branch-follow-up', label: 'Follow-up' } } }],
  }, 200);
  const previousBinding = await get<{ targetVersionNo: number; isPublicBranch: boolean }>(targetPath + '/branch-review-composition');
  expect(previousBinding.isPublicBranch).toBe(true);
  const nextSupplemental = await write<{ id: string; state: string }>('POST', targetPath + '/question-set-versions', {
    expectedVersionNo: previousBinding.targetVersionNo, action: 'publish', expectedDraftRevision: preparedTarget.revision,
    changeReason: 'Clarify the supplemental question',
    compatibility: [{ previousFieldKey: 'follow-up', fieldKey: 'follow-up' }],
  }, 201);
  expect(nextSupplemental.state).toBe('prepared');

  checkpoint('event-branch-repin');
  const replacementGuest = await browser.newContext({
    ...respondentViewport, baseURL: fixture('SYNTHETIC_ORIGIN'), locale: 'ja-JP',
  });
  try {
    const priorForm = await replacementGuest.request.get(publicPath);
    expect(priorForm.status()).toBe(200);
    expect((await priorForm.json()).data.schemaDigest).toBe(published.schemaDigest);
    expect((await replacementGuest.request.get(headerPath)).status()).toBe(200);

    await page.getByTestId('aq-event-editor').getByRole('button', { name: '分岐', exact: true }).click();
    if (!await review.locator('details').evaluate(element => (element as HTMLDetailsElement).open)) {
      await review.locator('summary').click();
    }
    const [commonVersionsResponse] = await Promise.all([
      observe(page, 'GET', route + '/versions'),
      review.getByRole('button', { name: '設問の版を読み込む · 共通設問の版を選択', exact: true }).click(),
    ]);
    const commonVersions = await readData<{ items: { id: string }[] }>(commonVersionsResponse, 200);
    expect(commonVersions.items).toContainEqual(expect.objectContaining({ id: nextCommon.id }));
    const commonVersion = review.getByRole('combobox', { name: '共通設問の版を選択', exact: true });
    await expect(commonVersion).toBeEnabled();
    const loadSupplemental = observe(page, 'GET', targetPath + '/question-set-versions');
    await review.getByRole('button', { name: '設問の版を読み込む · 追加設問の版を選択', exact: true }).click();
    const supplementalVersions = await readData<{ items: { id: string }[] }>(await loadSupplemental, 200);
    expect(supplementalVersions.items).toContainEqual(expect.objectContaining({ id: nextSupplemental.id }));
    const supplementalVersion = review.getByRole('combobox', { name: '追加設問の版を選択', exact: true });
    await supplementalVersion.selectOption(nextSupplemental.id);
    await commonVersion.selectOption(nextCommon.id);
    await review.getByRole('button', { name: '関連付け済みの分岐グラフを読み込む', exact: true }).click();
    await review.getByRole('button', { name: /分岐グラフをプレビュー/ }).click();
    await review.getByRole('button', { name: 'この構成をプレビュー', exact: true }).click();
    await expect(review.getByRole('heading', { name: 'レビュー済みの分岐ルール' })).toBeVisible();
    await expect(review.getByRole('textbox', { name: revisedFollowUp, exact: true })).toBeVisible();
    await expect(publish).toBeDisabled();
    await review.getByRole('checkbox', { name: 'レビューしたルールをこの発表の回答者に公開します。' }).check();
    const repinning = observe(page, 'POST', targetPath + '/branch-publication');
    await publish.click();
    const repinResponse = await repinning;
    const repinned = await readData<{ branchGraphVersionId: string; schemaDigest: string; targetVersionNo: number }>(repinResponse, 201);
    expect(repinResponse.request().postDataJSON()).toMatchObject({ candidateVersions: {
      commonVersionId: nextCommon.id, supplementalVersionId: nextSupplemental.id,
    } });
    expect(repinned.branchGraphVersionId).toBe(nextGraph.id);
    expect(repinned.schemaDigest).not.toBe(published.schemaDigest);
    expect((await replacementGuest.request.get(headerPath)).status()).toBe(404);

    checkpoint('event-branch-replacement-response');
    const audience = await replacementGuest.newPage();
    const loading = observe(audience, 'GET', publicPath);
    await audience.goto('/app/aq/surveys/' + target.surveyEntryRef, { waitUntil: 'domcontentloaded' });
    const replacementForm = await readData<{ schemaDigest: string; headerImage?: unknown }>(await loading, 200);
    expect(replacementForm.schemaDigest).toBe(repinned.schemaDigest);
    expect(replacementForm.headerImage).toBeUndefined();
    await audience.getByRole('group', { name: /Continue to the revised follow-up/ }).getByRole('radio').first().check();
    await audience.getByRole('button', { name: '次のページ', exact: true }).click();
    await audience.getByRole('textbox', { name: revisedFollowUp, exact: true }).fill('Synthetic replacement response');
    const receipt = observe(audience, 'POST', publicPath + '/submissions');
    await audience.getByRole('button', { name: '送信', exact: true }).click();
    const acceptedReplacement = await receipt;
    expect(acceptedReplacement.status()).toBe(201);
    expect(acceptedReplacement.request().postDataJSON()).toMatchObject({
      schemaDigest: repinned.schemaDigest,
      answers: [{ fieldKey: 'route', value: true }, { fieldKey: 'follow-up', value: 'Synthetic replacement response' }],
    });

    checkpoint('event-branch-review-replacement-header');
    const newReview = await get<{ reviewDigest: string }>(targetPath + '/header-review?expectedVersionNo=' + repinned.targetVersionNo);
    const reviewedHeader = await write<{ headerImageRef: string; targetVersionNo: number }>('PUT', targetPath + '/header',
      { expectedVersionNo: repinned.targetVersionNo, headerReviewDigest: newReview.reviewDigest }, 200);
    expect(reviewedHeader.headerImageRef).not.toBe(selectedHeader.headerImageRef);
    const newHeaderPath = publicPath + '/header/' + reviewedHeader.headerImageRef;
    expect((await replacementGuest.request.get(newHeaderPath)).status()).toBe(200);
    checkpoint('event-branch-revoke-header');
    const revoke = await csrfAwareRequest(page.request, 'DELETE',
      targetPath + '/header?expectedVersionNo=' + reviewedHeader.targetVersionNo);
    expect(revoke.status()).toBe(200);
    expect((await replacementGuest.request.get(newHeaderPath)).status()).toBe(404);
  } finally {
    await replacementGuest.close();
  }
});

test('renders pinned public sections and distributes the authorized target QR', async ({ page, browser, browserName, request }) => {
  test.setTimeout(120_000);
  const eventId = fixture('EVENT_ID');
  const eventPath = `${core}/events/${eventId}`;
  const owner = { scopeType: 'project', scopeId: fixture('EVENT_PROJECT_ID') };
  await loginViaApi(page.request, credentials('SYNTHETIC'));
  await openEventReception(page, eventId);
  const form = await csrfAwareRequest(page.request, 'POST', formPath, {
    data: { owner, purpose: 'survey', title: `Synthetic sectional Event survey ${randomUUID()}` },
  });
  expect(form.status()).toBe(201);
  const { data: { id: formId, versionNo } } = await form.json();
  const publication = await csrfAwareRequest(page.request, 'POST', `${formPath}/${formId}/versions`, {
    data: { expectedVersionNo: versionNo, action: 'publish', fields: [
      { fieldKey: 'first', label: 'First answer', type: 'text', required: true, constraints: {
        section: { sectionKey: 'intro', label: 'Introduction', labelTranslations: { ja: '導入セクション' } },
      } },
      { fieldKey: 'second', label: 'Second answer', type: 'text', required: true, constraints: {
        section: { sectionKey: 'details', label: 'Details', labelTranslations: { ja: '詳細セクション' } },
      } },
    ] },
  });
  expect(publication.status()).toBe(201);
  const { data: { id: commonVersionId } } = await publication.json();
  const campaign = await csrfAwareRequest(page.request, 'POST', eventPath + '/survey-campaigns', {
    data: { formDefinitionId: formId },
  });
  expect(campaign.status()).toBe(201);
  const { data: linked } = await campaign.json();
  const presentation = await csrfAwareRequest(page.request, 'POST', eventPath + '/presentations', {
    data: { schedule: { title: 'Synthetic sectional presentation', startAt: new Date().toISOString(),
      endAt: new Date(Date.now() + 60_000).toISOString() } },
  });
  expect(presentation.status()).toBe(201);
  const { data: createdPresentation } = await presentation.json();
  const campaignPath = `${core}/survey-campaigns/${linked.id}`;
  const target = await csrfAwareRequest(page.request, 'POST', campaignPath + '/targets', {
    data: { presentationId: createdPresentation.presentation.id, commonVersionId,
      settings: { enabled: true, resultsStopped: false } },
  });
  expect(target.status()).toBe(201);
  const { data: { id: targetId, surveyEntryRef } } = await target.json();
  const enabled = await csrfAwareRequest(page.request, 'PATCH', campaignPath, {
    data: { expectedVersionNo: linked.versionNo, enabled: true, published: true },
  });
  expect(enabled.status()).toBe(200);

  const guest = await browser.newContext({ baseURL: fixture('SYNTHETIC_ORIGIN'), locale: 'ja-JP' });
  try {
    const audience = await guest.newPage();
    await audience.goto(`/app/aq/surveys/${surveyEntryRef}`);
    await expect(audience.getByRole('heading', { name: '導入セクション' })).toBeVisible();
    await audience.getByRole('textbox', { name: 'First answer', exact: true }).fill('First synthetic answer');
    await audience.getByRole('button', { name: '次のページ', exact: true }).press('Enter');
    await expect(audience.getByRole('heading', { name: '詳細セクション' })).toBeVisible();
    await audience.getByRole('textbox', { name: 'Second answer', exact: true }).fill('Second synthetic answer');
    await audience.getByRole('button', { name: '前のページ', exact: true }).press('Enter');
    await expect(audience.getByRole('textbox', { name: 'First answer', exact: true })).toHaveValue('First synthetic answer');
    await audience.getByRole('button', { name: '次のページ', exact: true }).press('Enter');
    const receipt = observe(audience, 'POST', `/api/v1/public/surveys/${surveyEntryRef}/submissions`);
    await audience.getByRole('button', { name: '送信', exact: true }).press('Enter');
    expect((await receipt).status()).toBe(201);
  } finally {
    await guest.close();
  }
  const reopenTargetShare = async () => {
    await page.reload();
    await page.getByTestId('aq-campaign').selectOption(linked.id);
    await page.getByTestId('aq-target').selectOption(targetId);
  };
  await reopenTargetShare();
  const targetShare = page.getByRole('region', { name: '回答リンクとQRコード' });
  const url = new URL(`/app/aq/surveys/${surveyEntryRef}`, fixture('SYNTHETIC_ORIGIN')).href;
  await expect(targetShare.getByRole('textbox', { name: '回答URL' })).toHaveValue(url);
  await expect(targetShare.getByRole('img', { name: 'アンケート回答ページのQRコード' }))
    .toHaveJSProperty('complete', true);
  await expect(targetShare.getByRole('img', { name: 'アンケート回答ページのQRコード' }))
    .not.toHaveJSProperty('naturalWidth', 0);

  if (browserName === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await targetShare.getByRole('button', { name: '回答URLをコピー' }).click();
    await expect(targetShare.getByText('回答URLをコピーしました。', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  }

  await targetShare.getByRole('button', { name: '全画面QR表示' }).click();
  const projection = targetShare.getByRole('dialog', { name: 'Synthetic sectional presentation' });
  await expect(projection.getByRole('img', { name: '投影用アンケートQRコード' })).toBeVisible();
  if (browserName === 'chromium') {
    await expect.poll(() => page.evaluate(() =>
      document.fullscreenElement?.classList.contains('qr-projection-surface'))).toBe(true);
  }
  await projection.getByRole('button', { name: '全画面表示を終了' }).click();
  await expect(projection).toBeHidden();
  await expect.poll(() => page.evaluate(() => !document.fullscreenElement)).toBe(true);

  const publicPath = `/api/v1/public/surveys/${surveyEntryRef}`;
  const readPublicPublication = async () => {
    const response = await request.get(publicPath);
    expect(response.status()).toBe(200);
    return (await response.json() as { data: { versionRef: string; schemaDigest: string } }).data;
  };
  const originalPublication = await readPublicPublication();
  expect(originalPublication.versionRef).toBeTruthy();
  expect(originalPublication.schemaDigest).toMatch(/^[a-f0-9]{64}$/i);

  const expectPosterLogo = async (pngBase64: string, expectedRgb: number[]) => {
    await targetShare.getByLabel('イベントロゴ（PNG/JPEG・2MB以下）').setInputFiles({
      name: 'synthetic-event.png',
      mimeType: 'image/png',
      buffer: Buffer.from(pngBase64, 'base64'),
    });
    await expect(targetShare.getByRole('img', { name: '選択したイベントロゴ' })).toBeVisible();
    const downloading = page.waitForEvent('download');
    await targetShare.getByRole('button', { name: 'A4ポスター PDFを保存' }).click();
    const poster = await downloading;
    expect(poster.suggestedFilename()).toBe('presentation-qr-poster-a4.pdf');
    const chunks: Buffer[] = [];
    for await (const chunk of await poster.createReadStream()) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    const pdf = bytes.toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf).toContain('/MediaBox [0 0 595.276 841.89]');

    // Read the poster generator's single lossless RGB image and sample the logo center.
    const image = /5 0 obj\n<< \/Type \/XObject \/Subtype \/Image \/Width 1654 \/Height 2339 \/ColorSpace \/DeviceRGB \/BitsPerComponent 8 \/Filter \/FlateDecode \/Length (\d+) >>\nstream\n/.exec(pdf);
    if (!image) throw new Error('The poster is missing its expected lossless image.');
    const start = image.index + image[0].length;
    const rgb = inflateSync(bytes.subarray(start, start + Number(image[1])), { maxOutputLength: 1654 * 2339 * 3 });
    expect(rgb.length).toBe(1654 * 2339 * 3);
    const logoCenter = (200 * 1654 + 827) * 3;
    expect([...rgb.subarray(logoCenter, logoCenter + 3)]).toEqual(expectedRgb);
  };
  await expectPosterLogo(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGNkYGhgwAaYsIoOWgkAaYgAkK2VydMAAAAASUVORK5CYII=',
    [0, 0, 128],
  );
  await expectPosterLogo(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP8z4AdMOEQH6QSAM1BAQ/oQeJvAAAAAElFTkSuQmCC',
    [255, 0, 0],
  );
  expect(await readPublicPublication()).toEqual(originalPublication);

  if (browserName === 'chromium') {
    await page.route(page.url(), async route => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), 'permissions-policy': 'clipboard-write=(), fullscreen=()' },
      });
    }, { times: 1 });
    await reopenTargetShare();
    await targetShare.getByRole('button', { name: '回答URLをコピー' }).click();
    await expect(targetShare.getByText('コピーできませんでした。URL欄から手動でコピーしてください。')).toBeVisible();
    await expect(targetShare.getByRole('textbox', { name: '回答URL' })).toHaveValue(url);
    await targetShare.getByRole('button', { name: '全画面QR表示' }).click();
    await expect(projection.getByRole('img', { name: '投影用アンケートQRコード' })).toBeVisible();
    expect(await page.evaluate(() => !document.fullscreenElement)).toBe(true);
    await projection.getByRole('button', { name: '全画面表示を終了' }).click();
    await expect(projection).toBeHidden();
  }
});

test('authors and publishes all seven Workspace survey question types', async ({ page }, testInfo) => {
  test.setTimeout(75_000);
  const title = `Synthetic Workspace types ${randomUUID()}`;
  const initialTitle = title + ' draft';
  const firstUse = testInfo.project.name === 'chromium-mobile-viewport';
  let createdWorkspaceId: string | undefined;
  if (firstUse) {
    // The isolated basic profile provisions this owner through application startup.
    // The other browser retains coverage for the separately provisioned operator.
    const email = process.env.COGLATAS_SEED_ADMIN_EMAIL;
    const password = process.env.COGLATAS_SEED_ADMIN_PASSWORD;
    if (!email?.endsWith('@example.test') || !password) throw new Error('Missing synthetic bootstrap owner credentials.');
    await page.goto('/app/login');
    await page.getByTestId('login-email').fill(email);
    await page.getByTestId('login-password').fill(password);
    await page.getByTestId('login-submit').click();
    await page.getByTestId('create-workspace-action').click();
    const workspaceName = `AQ first use ${randomUUID()}`;
    await page.getByTestId('workspace-create-name').fill(workspaceName);
    const creation = observe(page, 'POST', '/api/workspaces');
    await page.getByRole('dialog').locator('button[type=submit]').click();
    const created = await readData<{ id: string; name: string }>(await creation, 201);
    expect(created.name).toBe(workspaceName);
    createdWorkspaceId = created.id;
    await expect(page.getByTestId('workspace-card').filter({ hasText: workspaceName })).toBeVisible();
  } else {
    await loginViaApi(page.request, credentials('SYNTHETIC'));
    await page.goto('/app/workspaces');
  }
  await page.getByTestId('mobile-nav-toggle').click();
  await page.getByTestId('mobile-navigation').locator('a[href="/app/aq/forms"]').click();
  if (firstUse) await page.getByTestId('aq-open-events').click();

  const workspace = page.getByTestId('aq-forms-workspace');
  const [workspaceId] = await workspace.selectOption(createdWorkspaceId ?? fixture('WORKSPACE_ID'));
  expect(workspaceId).toMatch(/^[0-9a-f-]{36}$/i);
  const catalogue = page.getByTestId('aq-open-catalogue');
  if (firstUse) {
    const realtime = page.getByTestId('realtime-connection-state');
    await expect(realtime).toHaveText('Realtime updates connected.');
    for (const capability of ['survey.questions.edit', 'survey.manage']) {
      const grant = page.getByTestId('aq-grant-' + capability);
      await expect(grant).toBeEnabled();
      if (capability === 'survey.questions.edit') await expect(catalogue).toHaveCount(0);
      const granting = observe(page, 'POST', '/api/tenant/capability-grants');
      // Each self-grant publishes an authorization invalidation. Finish the
      // normal reconnect and scope recheck before making the next decision.
      const reconnecting = observe(page, 'POST', '/hubs/app/negotiate');
      await grant.click();
      const [response, reconnected] = await Promise.all([granting, reconnecting]);
      expect(reconnected.status()).toBe(200);
      await expect(realtime).toHaveText('Realtime updates connected.');
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toMatchObject({
        capabilityKey: capability, scopeType: 1, scopeId: workspaceId, expiresAt: null,
      });
      await expect(grant).toHaveCount(0);
    }
  }
  await expect(catalogue).toHaveAttribute('href', `/app/workspaces/${workspaceId}/survey-forms`);
  await catalogue.click();
  await expect(page).toHaveURL(new URL(`/app/workspaces/${workspaceId}/survey-forms`, page.url()).href);
  await page.getByRole('link', { name: '新しいアンケート', exact: true }).click();
  await expect(page).toHaveURL(new URL(`/app/workspaces/${workspaceId}/survey-forms/new`, page.url()).href);
  await page.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(initialTitle);
  const creating = observe(page, 'POST', formPath);
  await page.getByRole('button', { name: '下書きを作成', exact: true }).click();
  const { id } = await readData<{ id: string }>(await creating, 201);
  const editorUrl = new URL(`/app/workspaces/${workspaceId}/survey-forms/${id}/edit`, page.url()).href;
  await expect(page).toHaveURL(editorUrl);
  await page.getByRole('button', { name: 'アンケート一覧に戻る', exact: true }).click();
  await expect(page).toHaveURL(new URL(`/app/workspaces/${workspaceId}/survey-forms`, page.url()).href);
  await page.getByRole('button', { name: `下書きの詳細を編集 · ${initialTitle}`, exact: true }).click();
  const details = page.locator('li form').filter({
    has: page.getByRole('button', { name: '下書きの詳細を保存', exact: true }),
  });
  const description = 'Synthetic survey description';
  await details.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(title);
  await details.getByRole('textbox', { name: '説明（任意）', exact: true }).fill(description);
  const savingDetails = observe(page, 'PATCH', `${formPath}/${id}/metadata`);
  await details.getByRole('button', { name: '下書きの詳細を保存', exact: true }).click();
  expect(await readData<{ id: string; title: string; description: string }>(await savingDetails, 200))
    .toMatchObject({ id, title, description });
  await expect(page.getByText(description, { exact: true })).toBeVisible();
  const openEditor = () => page.getByRole('button', { name: `下書きを編集 · ${title}`, exact: true }).click();
  await openEditor();
  await expect(page).toHaveURL(editorUrl);

  const types = ['text', 'number', 'scale', 'date', 'boolean', 'singleChoice', 'multipleChoice'];
  const sections = page.locator('app-aq-workspace-draft-editor section.aq-management-section');
  for (const [index, type] of types.entries()) {
    await page.getByRole('combobox', { name: '設問の種類', exact: true }).selectOption(type);
    const addLabel = type === 'text' ? '自由記述の設問を追加' : '設問を追加';
    await page.getByRole('button', { name: addLabel, exact: true }).click();
    const row = sections.nth(index);
    await row.getByRole('textbox', { name: `設問 ${index + 1}`, exact: true }).fill(`Synthetic ${type}`);
    if (type === 'singleChoice' || type === 'multipleChoice') {
      await row.getByRole('textbox', { name: '選択肢 1', exact: true }).fill('First choice');
      await row.getByRole('button', { name: '選択肢を追加', exact: true }).click();
      await row.getByRole('textbox', { name: '選択肢 2', exact: true }).fill('Second choice');
    }
  }

  const draftPath = `${formPath}/${id}/question-draft`;
  await readSavedWorkspaceDraft(page, id);
  const row = sections.last();
  await row.locator('summary').filter({ hasText: '翻訳（任意）' }).click();
  const translatedSave = observe(page, 'PATCH', draftPath + '/questions');
  await row.locator('[data-option-translation=ja]').nth(1).fill('二番目の選択肢');
  expect((await translatedSave).status()).toBe(200);
  const original = await readSavedWorkspaceDraft(page, id);
  const originalOptions = original.questions.at(-1)!.field.options!;
  const movedSave = observe(page, 'PATCH', draftPath + '/questions');
  await row.getByRole('button', { name: '設問 7 選択肢 2 上へ移動', exact: true }).press('Enter');
  expect((await movedSave).status()).toBe(200);
  await expect(row.getByRole('button', { name: '設問 7 選択肢 1 下へ移動', exact: true })).toBeFocused();
  const moved = await readSavedWorkspaceDraft(page, id);
  expect(moved.questions.at(-1)!.field.options).toEqual([originalOptions[1], originalOptions[0]]);

  const stale = await csrfAwareRequest(page.request, 'PUT', `${formPath}/${id}/question-draft`, {
    data: { expectedVersionNo: original.revision, fields: original.questions.map(question => question.field) },
  });
  expect(stale.status()).toBe(409);

  const undoSave = observe(page, 'PATCH', draftPath + '/questions');
  await page.getByRole('button', { name: '設問の編集を元に戻す', exact: true }).press('Enter');
  expect((await undoSave).status()).toBe(200);
  const undone = await readSavedWorkspaceDraft(page, id);
  expect(undone.questions.at(-1)!.field.options).toEqual(originalOptions);
  const redoSave = observe(page, 'PATCH', draftPath + '/questions');
  await page.getByRole('button', { name: '設問の編集をやり直す', exact: true }).press('Enter');
  expect((await redoSave).status()).toBe(200);
  const { revision, questions } = await readSavedWorkspaceDraft(page, id);
  expect(revision).toBeGreaterThan(undone.revision);
  expect(questions.at(-1)!.field.options).toEqual([originalOptions[1], originalOptions[0]]);
  await page.getByRole('button', { name: 'アンケート一覧に戻る', exact: true }).click();
  await openEditor();
  await expect(page).toHaveURL(editorUrl);
  await page.reload();
  await expect(page).toHaveURL(editorUrl);
  await expect(sections).toHaveCount(types.length);
  await expect(sections.last().getByRole('textbox', { name: '選択肢 2', exact: true })).toHaveValue('First choice');
  await expect(page.getByRole('button', { name: '設問の編集を元に戻す', exact: true })).toBeDisabled();

  await page.getByRole('button', { name: '初回公開を確認', exact: true }).click();
  const versionsPath = `${formPath}/${id}/versions`;
  const publishing = observe(page, 'POST', versionsPath);
  await page.getByRole('button', { name: '保存した設問を公開', exact: true }).click();
  const publication = await publishing;
  const version = await readData<{ id: string; versionNo: number }>(publication, 201);
  expect(publication.request().postDataJSON()).toMatchObject({ expectedDraftRevision: revision });
  expect(version.versionNo).toBe(1);
  await page.getByRole('button', { name: 'アンケート一覧に戻る', exact: true }).click();
  await expect(page).toHaveURL(new URL(`/app/workspaces/${workspaceId}/survey-forms`, page.url()).href);

  const publishedTitle = title + ' renamed after publication';
  await page.getByRole('button', { name: `公開済みアンケートの詳細を編集 · ${title}`, exact: true }).click();
  const savePublishedDetails = page.getByRole('button', { name: '公開済みアンケートの詳細を保存', exact: true });
  const publishedDetails = page.locator('li form').filter({ has: savePublishedDetails });
  await publishedDetails.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(publishedTitle);
  const metadataSave = observe(page, 'PATCH', `${formPath}/${id}/metadata`);
  await savePublishedDetails.click();
  const metadataResponse = await metadataSave;
  const updated = await readData<{ id: string; title: string; versionNo: number }>(metadataResponse, 200);
  expect(updated).toMatchObject({ id, title: publishedTitle });
  expect(metadataResponse.request().postDataJSON()).toMatchObject({
    expectedTitle: title,
    expectedVersionNo: updated.versionNo,
  });
  await expect(page.getByRole('button', {
    name: `公開済みアンケートの詳細を編集 · ${publishedTitle}`, exact: true,
  })).toBeVisible();

  await page.getByRole('searchbox', { name: 'アンケートを検索' }).fill(publishedTitle);
  await page.getByRole('combobox', { name: '公開状態' }).selectOption('published');
  const cataloguePath = `${core}/workspaces/${workspaceId}/survey-forms`;
  const filtered = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === 'GET' && url.pathname === cataloguePath &&
      url.searchParams.get('search') === publishedTitle && url.searchParams.get('state') === 'published';
  });
  await page.getByRole('button', { name: '絞り込む', exact: true }).click();
  const matches = await readData<{ items: { id: string; title: string }[] }>(await filtered, 200);
  expect(matches.items).toMatchObject([{ id, title: publishedTitle }]);
  await expect(page.getByRole('button', {
    name: `公開済みアンケートの詳細を編集 · ${publishedTitle}`, exact: true,
  })).toBeVisible();

  const saved = await page.request.get(`${versionsPath}/${version.id}`);
  expect(saved.status()).toBe(200);
  const { data } = await saved.json();
  expect(data.fields).toMatchObject(types.map(type => ({
    label: `Synthetic ${type}`,
    type,
    ...(type === 'scale' ? { constraints: { minimum: 1, maximum: 5, step: 1 } } : {}),
    ...(type === 'singleChoice' || type === 'multipleChoice'
      ? { options: type === 'multipleChoice' ? [originalOptions[1], originalOptions[0]] : [{ label: 'First choice' }, { label: 'Second choice' }] } : {}),
  })));
});

test('selects a published Workspace template and opens an independent draft', async ({ page }, testInfo) => {
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  checkpoint('template-seed');
  const workspaceId = fixture('WORKSPACE_ID');
  const owner = { scopeType: 'workspace', scopeId: workspaceId };
  const suffix = randomUUID();
  const name = `Workspace template ${suffix}`;
  const title = `Template copy ${suffix}`;
  const sourceTitle = `Template source ${suffix}`;
  test.setTimeout(120_000);
  await loginViaApi(page.request, credentials('SYNTHETIC'));
  const source = await csrfAwareRequest(page.request, 'POST', formPath, {
    data: { owner, purpose: 'survey', title: sourceTitle },
  });
  expect(source.status()).toBe(201);
  const { data: sourceForm } = await source.json();
  const version = await csrfAwareRequest(page.request, 'POST', `${formPath}/${sourceForm.id}/versions`, {
    data: { expectedVersionNo: sourceForm.versionNo, action: 'publish',
      fields: [{ fieldKey: 'original', label: 'Template question', type: 'text', required: true }] },
  });
  expect(version.status()).toBe(201);
  const { data: sourceVersion } = await version.json();
  const template = await csrfAwareRequest(page.request, 'POST', core + '/survey-templates', {
    data: { expectedRevision: 0, owner, source: { formId: sourceForm.id, versionId: sourceVersion.id }, title: name },
  });
  expect(template.status()).toBe(201);
  const { data: templateVersion } = await template.json();

  checkpoint('template-workspace-apply');
  await page.goto(`/app/workspaces/${workspaceId}/survey-forms/new`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'テンプレートライブラリを開く', exact: true }).click();
  await page.getByRole('button', { name: `テンプレートを選択 · ${name}`, exact: true }).click();
  await page.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(title);
  const creation = observe(page, 'POST', formPath);
  await page.getByRole('button', { name: '下書きを作成', exact: true }).click();
  const created = await creation;
  const { id } = await readData<{ id: string }>(created, 201);
  expect(created.request().postDataJSON()).toMatchObject({
    template: { templateId: templateVersion.id, templateVersionId: templateVersion.versionId },
  });
  await expect(page).toHaveURL(new URL(`/app/workspaces/${workspaceId}/survey-forms/${id}/edit`, page.url()).href);
  await expect(page.getByRole('textbox', { name: '設問 1', exact: true })).toHaveValue('Template question');
  const saved = await page.request.get(`${formPath}/${id}/question-draft`);
  const { data } = await saved.json();
  expect(data.questions[0].field.fieldKey).not.toBe('original');

  checkpoint('template-workspace-duplicate');
  await page.goto('/app/aq/forms', { waitUntil: 'domcontentloaded' });
  await page.getByRole('searchbox', { name: '名前または説明で検索', exact: true }).fill(sourceTitle);
  await page.getByRole('button', { name: '絞り込む', exact: true }).click();
  await page.locator('summary').and(page.getByLabel('フォームの操作 · ' + sourceTitle, { exact: true })).click();
  await page.getByRole('link', { name: '複製 · ' + sourceTitle, exact: true }).click();
  await expect(page).toHaveURL(new URL(`/app/workspaces/${workspaceId}/survey-forms/new?from=${sourceForm.id}`, page.url()).href);
  const duplicate = page.getByRole('button', { name: '下書きを作成', exact: true });
  await expect(duplicate).toBeDisabled();
  await page.getByRole('button', { name: '版 ' + sourceVersion.versionNo, exact: true }).click();
  await expect(page.getByText('Template question', { exact: false })).toBeVisible();
  await page.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(`Published survey copy ${suffix}`);
  const copying = observe(page, 'POST', formPath);
  await duplicate.click();
  const copied = await copying;
  expect(copied.request().postDataJSON()).toMatchObject({
    copyFrom: { formId: sourceForm.id, versionId: sourceVersion.id },
  });
  const { id: copyId } = await readData<{ id: string }>(copied, 201);
  expect(copyId).not.toBe(sourceForm.id);
  expect(copyId).not.toBe(id);
  await expect(page).toHaveURL(new URL(`/app/workspaces/${workspaceId}/survey-forms/${copyId}/edit`, page.url()).href);
  const copiedDraft = await page.request.get(`${formPath}/${copyId}/question-draft`);
  expect(copiedDraft.status()).toBe(200);
  const { data: copiedData } = await copiedDraft.json();
  expect(copiedData.questions[0].field.label).toBe('Template question');
  expect(copiedData.questions[0].field.fieldKey).not.toBe('original');

  const eventId = fixture('EVENT_ID');
  const projectId = fixture('EVENT_PROJECT_ID');
  const eventTitle = `Event template copy ${suffix}`;
  checkpoint('template-event-apply');
  const eventFormTitle = await openEventReception(page, eventId);
  await expect(page.getByTestId('realtime-connection-state')).toHaveText('Realtime updates connected.');
  await eventFormTitle.fill(eventTitle);
  await page.getByTestId('aq-standard-template').selectOption('library');
  const picker = page.locator('app-aq-event-template-picker');
  await picker.getByRole('combobox', { name: 'ライブラリの範囲', exact: true }).selectOption('workspace');
  await picker.getByRole('searchbox', { name: 'テンプレート名を検索', exact: true }).fill(name);
  const [searchedTemplates] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === core + '/survey-templates' &&
        url.searchParams.get('scopeType') === 'workspace' && url.searchParams.get('scopeId') === workspaceId &&
        url.searchParams.get('search') === name;
    }, { timeout: 25_000 }),
    picker.getByRole('button', { name: 'テンプレートを検索', exact: true }).click(),
  ]);
  const templates = await readData<{ items: { id: string }[] }>(searchedTemplates, 200);
  expect(templates.items).toContainEqual(expect.objectContaining({ id: templateVersion.id }));
  await picker.getByRole('combobox', { name: 'ライブラリのテンプレート', exact: true }).selectOption(templateVersion.id);
  const addEventForm = page.getByRole('button', { name: '共通フォームを追加', exact: true });
  await expect(addEventForm).toBeDisabled();
  await picker.getByRole('combobox', { name: 'テンプレートの公開版', exact: true }).selectOption(templateVersion.versionId);
  await expect(picker.getByText('Template question', { exact: true })).toBeVisible();
  const creatingEventForm = observe(page, 'POST', formPath);
  await addEventForm.click();
  const eventResponse = await creatingEventForm;
  expect(eventResponse.request().postDataJSON()).toMatchObject({
    owner: { scopeType: 'project', scopeId: projectId },
    template: { templateId: templateVersion.id, templateVersionId: templateVersion.versionId },
  });
  const eventForm = await readData<{ id: string; state: string }>(eventResponse, 201);
  expect(eventForm.state).toBe('draft');
  expect(eventForm.id).not.toBe(id);
  await expect(page.getByTestId('aq-common-form')).toHaveValue(eventForm.id);
  const eventDraft = await readSavedWorkspaceDraft(page, eventForm.id, false);
  expect(eventDraft.questions[0].field).toMatchObject({ label: 'Template question' });
  expect(eventDraft.questions[0].field.fieldKey).not.toBe('original');

  const personalTemplates = core + '/survey-templates';
  const personalTitle = `Personal template ${suffix}`;
  const revisionTitle = `Revised personal template ${suffix}`;
  checkpoint('template-personal-management');
  await page.goto('/app/aq/forms', { waitUntil: 'domcontentloaded' });
  await page.getByRole('link', { name: 'テンプレートを管理', exact: true }).click();
  const choosePersonalSource = async () => {
    await page.getByRole('searchbox', { name: '元のアンケートを探す', exact: true }).fill(sourceTitle);
    const sourceResults = page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === core + '/workspaces/' + workspaceId + '/survey-forms'
        && url.searchParams.get('search') === sourceTitle && url.searchParams.get('state') === 'published';
    }, { timeout: 20_000 });
    await page.locator('.template-manager').getByRole('button', { name: '検索', exact: true }).click();
    const { items } = await readData<{ items: { id: string }[] }>(await sourceResults, 200);
    expect(items).toContainEqual(expect.objectContaining({ id: sourceForm.id }));
    const source = page.getByRole('combobox', { name: '公開済みアンケート', exact: true });
    await expect(source).toBeEnabled();
    await source.selectOption(sourceForm.id);
    await expect(source).toHaveValue(sourceForm.id);
    const version = page.getByRole('button', { name: '版 ' + sourceVersion.versionNo, exact: true });
    await expect(version).toBeVisible();
    await version.click();
    await expect(page.getByText('Template question', { exact: false })).toBeVisible();
  };

  await page.getByRole('button', { name: '個人テンプレートを作成', exact: true }).click();
  await choosePersonalSource();
  await page.getByRole('textbox', { name: 'テンプレート名', exact: true }).fill(personalTitle);
  const publishingPersonal = observe(page, 'POST', personalTemplates);
  await page.getByRole('button', { name: 'テンプレートを公開', exact: true }).click();
  const personal = await readData<{ id: string; scope: string; revision: number }>(await publishingPersonal, 201);
  expect(personal).toMatchObject({ scope: 'personal', revision: 1 });
  await page.getByRole('button', { name: '新しい版を公開 · ' + personalTitle, exact: true }).click();
  await choosePersonalSource();
  await page.getByRole('textbox', { name: 'テンプレート名', exact: true }).fill(revisionTitle);
  const publishingRevision = observe(page, 'POST', `${personalTemplates}/${personal.id}/versions`);
  await page.getByRole('button', { name: '新しい版を公開', exact: true }).click();
  const revision = await readData<{ id: string; revision: number }>(await publishingRevision, 201);
  expect(revision).toMatchObject({ id: personal.id, revision: 2 });
  await page.getByRole('button', { name: '公開履歴 · ' + revisionTitle, exact: true }).click();
  const templateHistory = page.locator('app-aq-personal-template-history');
  await expect(templateHistory.getByText(personalTitle, { exact: true })).toBeVisible();
  await expect(templateHistory.getByText('現在の版', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '利用を終了 · ' + revisionTitle, exact: true }).click();
  const retiring = observe(page, 'POST', `${personalTemplates}/${personal.id}/retire`);
  await page.getByRole('button', { name: '利用終了を確認', exact: true }).click();
  const retired = await retiring;
  expect(retired.request().postDataJSON()).toEqual({ expectedRevision: 2 });
  expect(await readData<{ id: string; revision: number }>(retired, 200)).toMatchObject({ id: personal.id, revision: 3 });
  await expect(page.getByText('テンプレートの利用を終了しました。', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: revisionTitle, exact: true })).toHaveCount(0);
});

test('creates independent Workspace drafts from the standard template version', async ({ page }) => {
  test.setTimeout(75_000);
  const workspaceId = encodeURIComponent(fixture('WORKSPACE_ID'));
  const suffix = randomUUID();
  const firstTitle = `Synthetic template first ${suffix}`;
  const secondTitle = `Synthetic template second ${suffix}`;
  const original = '発表で印象に残ったことは何ですか？';
  await loginViaApi(page.request, credentials('SYNTHETIC'));
  await page.goto(`/app/workspaces/${workspaceId}/survey-forms`);

  async function createDraft(title: string) {
    await page.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(title);
    await page.getByRole('combobox', { name: 'フォームのテンプレート', exact: true })
      .selectOption('presentation-feedback-v1');
    const creating = observe(page, 'POST', formPath);
    await page.getByRole('button', { name: '下書きを作成', exact: true }).click();
    const response = await creating;
    expect(response.request().postDataJSON()).toMatchObject({
      owner: { scopeType: 'workspace', scopeId: workspaceId },
      standardTemplateVersion: 'presentation-feedback-v1',
    });
    return readData<{ id: string }>(response, 201);
  }

  const first = await createDraft(firstTitle);
  const second = await createDraft(secondTitle);
  expect(first.id).not.toBe(second.id);
  const openEditor = (title: string) => page.getByRole('button', { name: `下書きを編集 · ${title}`, exact: true }).click();
  await openEditor(firstTitle);
  const firstQuestion = page.getByRole('textbox', { name: '設問 1', exact: true });
  await expect(firstQuestion).toHaveValue(original);
  await firstQuestion.fill('Synthetic customized question');
  const saved = await readSavedWorkspaceDraft(page, first.id);
  expect(saved.questions[0].field.label).toBe('Synthetic customized question');

  await page.getByRole('button', { name: 'アンケート一覧に戻る', exact: true }).click();
  await openEditor(secondTitle);
  await expect(firstQuestion).toHaveValue(original);
  await expect(page.getByRole('textbox', { name: '設問 2', exact: true })).toHaveValue('発表への提案があればお書きください。');
});

async function openTenantGrantAdministration(page: Page) {
  await page.goto('/app/account');
  await page.getByRole('link', { name: '権限の付与', exact: true }).click();
  await expect(page.getByRole('heading', { name: '権限の付与', exact: true })).toBeVisible();
  await expect(page.getByTestId('realtime-connection-state')).toHaveText('Realtime updates connected.');
}

async function issueCapability(
  page: Page, recipient: Page, userId: string, capabilityKey: string, scope: { selection: string; id: string },
): Promise<string> {
  const authorityState = recipient.getByTestId('realtime-connection-state');
  await expect(authorityState).toHaveText('Realtime updates connected.');
  await page.getByRole('combobox', { name: '付与先', exact: true }).selectOption(userId);
  await page.getByRole('combobox', { name: '権限', exact: true }).selectOption(capabilityKey);
  await page.getByRole('combobox', { name: '適用範囲', exact: true }).selectOption(scope.selection);
  await page.getByRole('button', { name: '付与内容を確認' }).click();
  const issuance = observe(page, 'POST', '/api/tenant/capability-grants');
  const authorityRefresh = observe(recipient, 'POST', '/hubs/app/negotiate');
  await page.getByRole('button', { name: '権限を付与', exact: true }).click();
  const grant = await readData<{ id: string; subjectUserId: string; scopeId: string; capabilityKey: string }>(
    await issuance, 200);
  expect(grant).toMatchObject({ subjectUserId: userId, scopeId: scope.id, capabilityKey });
  expect((await authorityRefresh).status()).toBe(200);
  await expect(authorityState).toHaveText('Realtime updates connected.');
  return grant.id;
}

test('publishes an Event Survey, exports its results and closes reception through the first-use UI', async ({ page, browser }, testInfo) => {
  // The administrator, newly invited operator and respondent use separate sessions.
  // WebKit exceeded the 45-second default during the local invitation workflow.
  test.setTimeout(75_000);
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  checkpoint('first-use-authenticate');
  const email = process.env.COGLATAS_SEED_ADMIN_EMAIL;
  const password = process.env.COGLATAS_SEED_ADMIN_PASSWORD;
  if (!email?.endsWith('@example.test') || !password) throw new Error('Missing synthetic bootstrap owner credentials.');

  const admin = await browser.newPage({ locale: 'ja-JP', viewport: page.viewportSize() });
  const audience = await browser.newPage({ locale: 'ja-JP' });
  try {
    checkpoint('event-first-use-login');
    await admin.goto('/app/login', { waitUntil: 'domcontentloaded' });
    await admin.getByTestId('login-email').fill(email);
    await admin.getByTestId('login-password').fill(password);
    const login = observe(admin, 'POST', '/api/auth/login');
    await admin.getByTestId('login-submit').click();
    const signedIn = await login;
    expect(signedIn.status()).toBe(200);
    const { userId: adminId } = await signedIn.json() as { userId: string };
    expect(adminId).toMatch(/^[0-9a-f-]{36}$/i);

    checkpoint('first-use-invitation');
    const operatorEmail = `aq-first-use-${randomUUID()}@example.test`;
    await admin.goto('/app/admin/invites', { waitUntil: 'domcontentloaded' });
    await admin.getByTestId('invite-admin-open-create').click();
    const invitationDialog = admin.getByRole('dialog', { name: 'Create invite' });
    await invitationDialog.getByRole('combobox', { name: 'Workspace' }).selectOption({ label: 'Default Workspace' });
    await invitationDialog.getByRole('combobox', { name: 'Role' }).selectOption({ label: 'Member' });
    await invitationDialog.getByTestId('invite-admin-email').fill(operatorEmail);
    const invitation = observe(admin, 'POST', '/api/admin/invites');
    await invitationDialog.getByRole('button', { name: 'Create invite', exact: true }).click();
    expect((await invitation).status()).toBe(200);
    const inviteLink = admin.getByTestId('invite-admin-url');
    await expect(inviteLink).not.toBeEmpty();
    const inviteUrl = new URL((await inviteLink.textContent())!.trim(), admin.url());
    expect(inviteUrl.origin).toBe(new URL(admin.url()).origin);

    checkpoint('event-first-use-tenant-join');
    await page.goto(inviteUrl.href, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('invite-email')).toHaveValue(operatorEmail);
    await page.getByTestId('invite-display-name').fill('Synthetic AQ operator');
    const operatorPassword = 'AqFirstUse!' + randomUUID();
    await page.getByTestId('invite-password').fill(operatorPassword);
    await page.getByTestId('invite-confirm-password').fill(operatorPassword);
    const registration = observe(page, 'POST', '/api/invites/accept');
    await page.getByTestId('invite-submit').click();
    const registered = await registration;
    expect(registered.status()).toBe(200);
    const operator = await registered.json() as { email: string; userId: string };
    expect(operator.email).toBe(operatorEmail);
    expect(operator.userId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(operator.userId).not.toBe(adminId);
    await expect(page.getByTestId('workspace-dashboard')).toBeVisible();
    const tenantRead = observe(page, 'GET', '/api/tenants/current');
    await page.reload({ waitUntil: 'domcontentloaded' });
    const tenantResponse = await tenantRead;
    expect(tenantResponse.status()).toBe(200);
    const joinedTenant = await tenantResponse.json() as { tenantId: string; currentUserRole: string | number };
    expect(joinedTenant).toMatchObject({ tenantSlug: fixture('SYNTHETIC_TENANT_SLUG'), isAvailable: true });
    expect([3, 'Member']).toContain(joinedTenant.currentUserRole);

    checkpoint('event-first-use-workspace');
    const createWorkspace = page.getByTestId('create-workspace-action');
    await expect(createWorkspace).toHaveCount(0);
    await openTenantGrantAdministration(admin);
    await issueCapability(admin, page, operator.userId, 'workspace.create', { selection: 'tenant', id: joinedTenant.tenantId });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(createWorkspace).toBeEnabled();

    const workspaceName = `AQ first-use Workspace ${randomUUID()}`;
    await page.getByTestId('create-workspace-action').click();
    await page.getByTestId('workspace-create-name').fill(workspaceName);
    const workspaceCreation = observe(page, 'POST', '/api/workspaces');
    await page.getByRole('dialog').locator('button[type=submit]').click();
    const workspace = await readData<{ id: string; name: string }>(await workspaceCreation, 201);
    expect(workspace.name).toBe(workspaceName);
    await expect(page.getByTestId('workspace-card').filter({ hasText: workspaceName })).toBeVisible();
    checkpoint('event-first-use-project');
    const switcher = page.getByTestId('workspace-switcher');
    await switcher.selectOption(workspace.id);
    await expect(switcher).toHaveValue(workspace.id);

    checkpoint('first-use-project');
    await page.goto('/app/projects', { waitUntil: 'domcontentloaded' });
    const projectPath = `/api/workspaces/${workspace.id}/projects`;
    const optionsRead = observe(page, 'GET', projectPath + '/create-options');
    await page.getByTestId('projects-create-project').click();
    expect(await readData<{ workspaceId: string; canCreateUngrouped: boolean }>(await optionsRead, 200))
      .toMatchObject({ workspaceId: workspace.id, canCreateUngrouped: true });

    const projectTitle = `AQ first-use Project ${randomUUID()}`;
    const dialog = page.getByRole('dialog');
    const form = dialog.getByTestId('project-create-form');
    await form.getByTestId('project-create-title').fill(projectTitle);
    const projectCreation = observe(page, 'POST', projectPath);
    await dialog.locator('button[form="project-create-form"]').click();
    const project = await readData<{ id: string; workspaceId: string; title: string }>(await projectCreation, 201);
    expect(project).toMatchObject({ workspaceId: workspace.id, title: projectTitle });
    expect(project.id).toMatch(/^[0-9a-f-]{36}$/i);
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp('/projects/' + project.id + '(?:[/?#]|$)'));

    checkpoint('first-use-grants');
    await admin.reload({ waitUntil: 'domcontentloaded' });
    checkpoint('event-first-use-grants');
    const workspaceScope = { selection: workspace.id, id: workspace.id };
    await issueCapability(admin, page, operator.userId, 'survey.questions.edit', workspaceScope);
    await issueCapability(admin, page, operator.userId, 'survey.manage', workspaceScope);

    await page.getByTestId('mobile-nav-toggle').click();
    await page.getByTestId('mobile-navigation').locator('a[href="/app/aq/forms"]').click();
    await page.getByTestId('aq-open-events').click();
    await page.getByTestId('aq-forms-workspace').selectOption(workspace.id);
    checkpoint('first-use-event');
    await page.getByTestId('aq-event-create-toggle').click();
    await page.getByTestId('aq-event-project').selectOption(project.id);
    checkpoint('event-first-use-event-editing');
    const eventTitle = `AQ first-use Event ${randomUUID()}`;
    await page.getByTestId('aq-event-title').fill(eventTitle);
    await page.getByTestId('aq-event-start').fill('2030-01-02T09:00');
    await page.getByTestId('aq-event-end').fill('2030-01-02T10:00');
    const eventCreation = observe(page, 'POST', '/api/events');
    await page.getByTestId('aq-event-create').click();
    const eventResponse = await eventCreation;
    expect(eventResponse.status()).toBe(200);
    const draft = await eventResponse.json() as { id: string; projectId: string; title: string; status: number | string };
    expect(draft).toMatchObject({ projectId: project.id, title: eventTitle });
    expect([0, 'Draft']).toContain(draft.status);
    expect(draft.id).toMatch(/^[0-9a-f-]{36}$/i);
    const managementUrl = `/app/aq/manage/${draft.id}`;
    const manageEvent = page.getByTestId('aq-created-event');
    await expect(manageEvent).toHaveAttribute('href', managementUrl);
    await manageEvent.click();
    await expect(page).toHaveURL(new URL(managementUrl, page.url()).href);

    const eventDetails = page.locator('app-aq-event-details-editor');
    await eventDetails.getByRole('button', { name: 'イベントの詳細を編集', exact: true }).click();
    const eventLocation = 'Synthetic AQ hall';
    await eventDetails.getByRole('textbox', { name: '場所', exact: true }).fill(eventLocation);
    const eventEdit = observe(page, 'PATCH', `/api/events/${draft.id}`);
    await eventDetails.getByRole('button', { name: 'イベントの詳細を保存', exact: true }).click();
    const editedEvent = await eventEdit;
    expect(editedEvent.status()).toBe(200);
    expect(await editedEvent.json()).toMatchObject({ id: draft.id, location: eventLocation });

    await page.getByTestId('mobile-nav-toggle').click();
    await page.getByTestId('mobile-navigation').locator('a[href="/app/aq/forms"]').click();
    await page.getByTestId('aq-forms-workspace').selectOption(workspace.id);
    checkpoint('event-first-use-survey-authoring');
    const catalogue = page.getByTestId('aq-open-catalogue');
    await expect(catalogue).toHaveAttribute('href', `/app/workspaces/${workspace.id}/survey-forms`);
    await catalogue.click();
    await expect(page).toHaveURL(new URL(`/app/workspaces/${workspace.id}/survey-forms`, page.url()).href);
    await page.getByRole('link', { name: '新しいアンケート', exact: true }).click();
    checkpoint('first-use-survey');
    await expect(page).toHaveURL(new URL(`/app/workspaces/${workspace.id}/survey-forms/new`, page.url()).href);
    const surveyTitle = `AQ first-use Survey ${randomUUID()}`;
    const titleField = page.getByRole('textbox', { name: 'アンケート名', exact: true });
    await titleField.fill(surveyTitle);
    await expect(titleField).toHaveValue(surveyTitle);
    const surveyCreation = observe(page, 'POST', formPath);
    await page.getByRole('button', { name: '下書きを作成', exact: true }).click();
    const surveyResponse = await surveyCreation;
    const survey = await readData<{ id: string; versionNo: number }>(surveyResponse, 201);
    expect(surveyResponse.request().postDataJSON()).toMatchObject({
      owner: { scopeType: 'workspace', scopeId: workspace.id }, title: surveyTitle, purpose: 'survey',
    });
    const editorUrl = new URL(`/app/workspaces/${workspace.id}/survey-forms/${survey.id}/edit`, page.url()).href;
    await expect(page).toHaveURL(editorUrl);
    await page.getByRole('button', { name: 'アンケート一覧に戻る', exact: true }).click();
    await expect(page).toHaveURL(new URL(`/app/workspaces/${workspace.id}/survey-forms`, page.url()).href);
    await page.getByRole('button', { name: `下書きの詳細を編集 · ${surveyTitle}`, exact: true }).click();
    const surveyDetails = page.locator('li form').filter({
      has: page.getByRole('button', { name: '下書きの詳細を保存', exact: true }),
    });
    const revisedSurveyTitle = `${surveyTitle} revised`;
    await surveyDetails.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(revisedSurveyTitle);
    const surveyEdit = observe(page, 'PATCH', `${formPath}/${survey.id}/metadata`);
    await surveyDetails.getByRole('button', { name: '下書きの詳細を保存', exact: true }).click();
    expect(await readData<{ id: string; title: string }>(await surveyEdit, 200))
      .toMatchObject({ id: survey.id, title: revisedSurveyTitle });
    await page.getByRole('button', { name: `下書きを編集 · ${revisedSurveyTitle}`, exact: true }).click();
    await expect(page).toHaveURL(editorUrl);

    await page.getByRole('combobox', { name: '設問の種類', exact: true }).selectOption('singleChoice');
    await page.getByRole('button', { name: '設問を追加', exact: true }).click();
    const question = page.locator('app-aq-workspace-draft-editor section.aq-management-section');
    await question.getByRole('textbox', { name: '設問 1', exact: true }).fill('Choose a workshop');
    await question.getByRole('textbox', { name: '選択肢 1', exact: true }).fill('Design');
    await question.getByRole('button', { name: '選択肢を追加', exact: true }).click();
    await question.getByRole('textbox', { name: '選択肢 2', exact: true }).fill('Engineering');
    const saved = await readSavedWorkspaceDraft(page, survey.id);
    expect(saved.questions).toHaveLength(1);
    expect(saved.questions[0].field).toMatchObject({
      label: 'Choose a workshop', type: 'singleChoice', options: [{ label: 'Design' }, { label: 'Engineering' }],
    });

    checkpoint('first-use-publish');
    await page.getByRole('button', { name: '初回公開を確認', exact: true }).click();
    const publishing = observe(page, 'POST', `${formPath}/${survey.id}/versions`);
    await page.getByRole('button', { name: '保存した設問を公開', exact: true }).click();
    const published = await publishing;
    expect(published.request().postDataJSON()).toMatchObject({
      expectedVersionNo: survey.versionNo, expectedDraftRevision: saved.revision,
    });
    const publishedVersion = await readData<{ id: string; versionNo: number }>(published, 201);
    expect(publishedVersion.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(publishedVersion.versionNo).toBe(1);

    checkpoint('first-use-presentation');
    await openEventReception(page, draft.id);
    const receptionPath = core + '/events/' + draft.id + '/feedback-settings';
    const receptionRead = observe(page, 'GET', receptionPath);
    await page.getByRole('link', { name: '受付', exact: true }).click();
    const reception = page.locator('app-aq-event-reception');
    const initialReception = await readData<{ versionNo: number }>(await receptionRead, 200);
    await reception.getByRole('button', { name: 'イベントの回答受付を停止', exact: true }).click();
    const pausingReception = observe(page, 'PATCH', receptionPath);
    await reception.getByRole('button', { name: '受付停止を確定', exact: true }).click();
    expect(await readData(await pausingReception, 200)).toMatchObject({
      versionNo: initialReception.versionNo + 1, settings: { receptionStopped: true },
    });
    await reception.getByRole('button', { name: 'イベントの回答受付を再開', exact: true }).click();
    const resumingReception = observe(page, 'PATCH', receptionPath);
    await reception.getByRole('button', { name: '受付再開を確定', exact: true }).click();
    expect(await readData(await resumingReception, 200)).toMatchObject({
      versionNo: initialReception.versionNo + 2, settings: { receptionStopped: false },
    });
    await reception.getByRole('link', { name: 'イベント管理', exact: true }).click();
    checkpoint('event-first-use-distribution');
    const presentationTitle = `AQ first-use presentation ${randomUUID()}`;
    await page.getByRole('textbox', { name: '発表名', exact: true }).fill(presentationTitle);
    await page.getByLabel('開始日時（この端末の時間帯）', { exact: true }).fill('2030-01-02T09:15');
    await page.getByLabel('終了日時（この端末の時間帯）', { exact: true }).fill('2030-01-02T09:45');
    const eventPath = `${core}/events/${draft.id}`;
    const presentationCreation = observe(page, 'POST', eventPath + '/presentations');
    await page.getByRole('button', { name: '発表を追加', exact: true }).click();
    const { presentation } = await readData<{ presentation: { id: string; title: string } }>(
      await presentationCreation, 201);
    expect(presentation.title).toBe(presentationTitle);

    await page.getByRole('link', { name: '評価フォーム', exact: true }).click();
    await expect(page.getByRole('heading', { name: '評価フォーム', exact: true })).toBeVisible();
    await page.getByTestId('aq-common-form').selectOption(survey.id);
    await page.getByTestId('aq-form-version').selectOption(publishedVersion.id);
    await page.getByTestId('aq-event-editor').getByRole('button', { name: '公開管理', exact: true }).click();
    const campaignCreation = observe(page, 'POST', eventPath + '/survey-campaigns');
    await page.getByRole('button', { name: 'このフォームでアンケートを作る', exact: true }).click();
    const campaign = await readData<{ id: string; eventId: string; formDefinitionId: string; published: boolean }>(
      await campaignCreation, 201);
    expect(campaign).toMatchObject({ eventId: draft.id, formDefinitionId: survey.id, published: false });
    await page.getByTestId('aq-campaign').selectOption(campaign.id);

    await page.getByRole('combobox', { name: '割り当て先の発表', exact: true }).selectOption(presentation.id);
    await page.getByRole('combobox', { name: '共通フォーム公開版', exact: true }).selectOption(publishedVersion.id);
    const targetCreation = observe(page, 'POST', `${core}/survey-campaigns/${campaign.id}/targets`);
    await page.getByRole('button', { name: '発表に割り当てる', exact: true }).click();
    const assigned = await targetCreation;
    const target = await readData<{ id: string; presentationId: string; campaignId: string }>(assigned, 201);
    expect(target).toMatchObject({ presentationId: presentation.id, campaignId: campaign.id });
    expect(assigned.request().postDataJSON()).toMatchObject({ commonVersionId: publishedVersion.id });
    await expect(page.getByTestId('aq-target').locator('option').filter({ hasText: presentationTitle })).toHaveValue(target.id);

    await page.getByRole('link', { name: '公開とQRコード', exact: true }).click();
    await expect(page.getByRole('heading', { name: '公開とQRコード', exact: true })).toBeVisible();
    await page.getByTestId('aq-review-event-publication').click();
    const eventPublication = observe(page, 'POST', eventPath + '/publish');
    await page.getByTestId('aq-confirm-event-publication').click();
    expect(await readData<{ id: string; status: string }>(await eventPublication, 200))
      .toMatchObject({ id: draft.id, status: 'published' });

    await page.getByTestId('aq-campaign').selectOption(campaign.id);
    const campaignPublication = observe(page, 'PATCH', `${core}/survey-campaigns/${campaign.id}`);
    await page.getByRole('button', { name: 'アンケートを公開', exact: true }).click();
    expect(await readData<{ id: string; published: boolean; enabled: boolean }>(await campaignPublication, 200))
      .toMatchObject({ id: campaign.id, published: true, enabled: true });
    await page.getByTestId('aq-target').selectOption(target.id);
    const issuing = observe(page, 'POST', `${core}/survey-targets/${target.id}/public-code/rotate`);
    await page.getByTestId('aq-rotate-target').click();
    expect((await issuing).status()).toBe(200);

    const targetShare = page.getByRole('region', { name: '回答リンクとQRコード' });
    const responseUrl = targetShare.getByRole('textbox', { name: '回答URL' });
    await expect(responseUrl).toHaveValue(/\/app\/aq\/surveys\/[^/?#]+$/u);
    const url = new URL(await responseUrl.inputValue());
    expect(url.origin).toBe(new URL(page.url()).origin);
    const code = url.pathname.split('/').at(-1);
    const qr = targetShare.getByRole('img', { name: 'アンケート回答ページのQRコード' });
    await expect(qr).toHaveJSProperty('complete', true);
    await expect(qr).not.toHaveJSProperty('naturalWidth', 0);
    checkpoint('event-first-use-response');
    await audience.goto(url.href, { waitUntil: 'domcontentloaded' });
    await audience.getByRole('radio', { name: 'Engineering', exact: true }).check();
    const submission = observe(audience, 'POST', `/api/v1/public/surveys/${code}/submissions`);
    await audience.getByRole('button', { name: '送信', exact: true }).click();
    expect(await readData<{ accepted: boolean }>(await submission, 201)).toMatchObject({ accepted: true });

    checkpoint('event-first-use-results');
    const readGrantId = await issueCapability(admin, page, operator.userId, 'feedback.read.managed', workspaceScope);
    await issueCapability(admin, page, operator.userId, 'feedback.export.aggregate', workspaceScope);

    const feedbackUrl = `/app/aq/feedback/${presentation.id}`;
    const feedbackPath = `${core}/presentations/${presentation.id}`;
    const capacityRead = observe(page, 'GET', eventPath + '/survey-capacity-health');
    await page.getByRole('navigation', { name: '発表イベントのナビゲーション' }).getByRole('link', { name: '分析', exact: true }).click();
    expect(await readData(await capacityRead, 200)).toMatchObject({
      cumulativeAcceptedCount: '1', capacityTotalsAgree: true,
      feedback: { responses: '1', respondingPresentations: '1', partial: false },
      assignments: { presentations: 1 },
      reception: { state: 'open', remainingSeconds: expect.any(Number) },
    });
    const capacity = page.getByRole('region', { name: 'イベントの回答受付枠', exact: true });
    const receptionWindow = page.getByRole('region', { name: 'イベントの回答受付期間', exact: true });
    await expect(receptionWindow.getByRole('status')).toHaveText('イベントの受付期間中');
    await expect(receptionWindow.getByText('確認時点の残り時間', { exact: true })).toBeVisible();
    const assignments = page.getByRole('region', { name: '発表の担当者割り当て', exact: true });
    await expect(assignments.locator('dl > div').filter({ has: page.getByText('イベントの発表数', { exact: true }) }).locator('dd')).toHaveText('1');
    for (const label of ['累計受付件数', '現在のイベント回答数', '回答がある発表数']) {
      await expect(capacity.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd')).toHaveText('1');
    }
    await expect(page.getByRole('heading', { name: 'イベント分析', exact: true })).toBeVisible();
    const analyticsRead = observe(page, 'GET', feedbackPath + '/feedback-summary');
    await page.getByLabel('発表', { exact: true }).selectOption(presentation.id);
    const analytics = await readData<{
      responses: number;
      publicationVersions: { items: { versionRef: string }[]; hasMore: boolean };
    }>(await analyticsRead, 200);
    expect(analytics.responses).toBe(1);
    expect(analytics.publicationVersions.items).toHaveLength(1);
    const [{ versionRef }] = analytics.publicationVersions.items;
    const readingVersion = page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === feedbackPath + '/feedback-summary'
        && url.searchParams.get('versionRef') === versionRef;
    });
    await page.getByRole('combobox', { name: '公開版', exact: true }).selectOption(versionRef);
    expect(await readData(await readingVersion, 200)).toMatchObject({ responses: 1 });
    await expect(page.getByRole('status').filter({ hasText: '回答数 1' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Choose a workshop', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'イベントのエクスポート', exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'イベントのフィードバック', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'イベントのフィードバック', exact: true })).toBeVisible();
    const inboxRead = observe(page, 'GET', core + '/feedback/inbox');
    await page.getByRole('combobox', { name: '発表', exact: true }).selectOption(presentation.id);
    const inboxResponse = await inboxRead;
    expect(inboxResponse.status()).toBe(200);
    expect(new URL(inboxResponse.url()).searchParams.get('presentationId')).toBe(presentation.id);
    await expect(page.getByRole('region', { name: 'レビュー受信箱' }).getByText('Engineering', { exact: true })).toBeVisible();

    const summaryRead = observe(page, 'GET', feedbackPath + '/feedback-summary');
    await page.getByRole('region', { name: 'レビュー受信箱' }).getByRole('link', { name: '発表のフィードバック', exact: true }).click();
    expect(await readData<{ responses: number }>(await summaryRead, 200)).toMatchObject({ responses: 1 });
    await expect(page.locator('.aq-response-total')).toHaveText('回答数 1');
    const responseRow = page.getByRole('listitem').filter({ has: page.locator('time') });
    await expect(responseRow).toContainText('Choose a workshop');
    await expect(responseRow).toContainText('Engineering');

    await page.goto(feedbackUrl + '?versionRef=' + encodeURIComponent(versionRef), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.aq-response-total')).toHaveText('回答数 1');
    checkpoint('event-csv-receipt');
    const exportRequest = observe(page, 'POST', feedbackPath + '/feedback-export');
    await page.getByRole('button', { name: '集計を準備', exact: true }).click();
    const pinnedExport = await exportRequest;
    expect(pinnedExport.request().postDataJSON()?.versionRef).toBe(versionRef);
    const { exportRequestId } = await readData<{ exportRequestId: string }>(pinnedExport, 202);
    const exportPath = `${core}/presentation-feedback-exports/${exportRequestId}`;
    const exportStatus = observe(page, 'GET', exportPath);
    const downloadGrant = observe(page, 'POST', exportPath + '/download-grants');
    const downloadContent = page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname.startsWith(exportPath + '/download-grants/') &&
        url.pathname.endsWith('/content') && url.searchParams.get('format') === 'csv';
    });
    const downloading = page.waitForEvent('download');
    checkpoint('event-csv-status');
    await page.getByRole('button', { name: 'CSVを確認・保存', exact: true }).click();
    expect(await readData<{ state: string }>(await exportStatus, 200)).toMatchObject({ state: 'ready' });
    checkpoint('event-csv-grant');
    expect((await downloadGrant).status()).toBe(201);
    checkpoint('event-csv-content');
    const content = await downloadContent;
    expect(content.status()).toBe(200);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    // Browser response inspection can omit the UTF-8 BOM present in the download.
    const receivedText = decoder.decode(await content.body());
    expect(receivedText.includes('Choose a workshop')).toBe(true);
    checkpoint('event-csv-browser-save');
    const csv = await downloading;
    expect(csv.suggestedFilename()).toBe('presentation-feedback.csv');
    expect(await csv.failure()).toBeNull();
    const savedBytes = await readFile(await csv.path());
    expect(savedBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    expect(decoder.decode(savedBytes) === receivedText).toBe(true);
    await csv.delete();

    checkpoint('event-first-use-close');
    await page.goto(managementUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'イベントの回答受付を停止', exact: true }).click();
    await expect(page.getByTestId('aq-event-reception-impact')).toBeVisible();
    const closing = observe(page, 'PATCH', eventPath + '/feedback-settings');
    await page.getByRole('button', { name: '受付停止を確定', exact: true }).click();
    const closed = await closing;
    expect(closed.status()).toBe(200);
    expect(closed.request().postDataJSON()).toMatchObject({ receptionStopped: true });
    await audience.reload({ waitUntil: 'domcontentloaded' });
    await expect(audience.getByText('このアンケートの受付は停止中です。', { exact: true })).toBeVisible();
    await expect(audience.getByRole('button', { name: '送信', exact: true })).toHaveCount(0);

    checkpoint('event-first-use-revocation');
    const permitted = observe(page, 'GET', feedbackPath + '/feedback-summary');
    await page.goto(feedbackUrl, { waitUntil: 'domcontentloaded' });
    expect((await permitted).status()).toBe(200);
    await expect(page.locator('.aq-response-total')).toBeVisible();
    await expect(page.getByTestId('realtime-connection-state')).toHaveText('Realtime updates connected.');

    checkpoint('event-first-use-revoke-command');
    const grantRow = admin.getByRole('listitem').filter({ hasText: 'feedback.read.managed' })
      .filter({ hasText: workspaceName });
    await grantRow.getByRole('button', { name: '権限を取り消す' }).click();
    const revocation = observe(admin, 'POST', `/api/tenant/capability-grants/${readGrantId}/revoke`);
    // The page cancels its parallel feedback read once either protected request is denied.
    const protectedPaths = new Set([feedbackPath + '/feedback', feedbackPath + '/feedback-summary']);
    const denied = page.waitForResponse(response =>
      response.request().method() === 'GET' &&
      protectedPaths.has(new URL(response.url()).pathname) &&
      response.status() === 404, { timeout: 25_000 });
    await admin.getByRole('button', { name: '取り消しを確定' }).click();
    expect((await revocation).status()).toBe(200);
    checkpoint('event-first-use-revoke-denial');
    expect((await denied).status()).toBe(404);
    await expect(page.getByText('フィードバックを表示できません。', { exact: true })).toBeVisible();
    await expect(page.locator('.aq-response-total')).toHaveCount(0);

    checkpoint('event-first-use-archive');
    await page.goto(managementUrl, { waitUntil: 'domcontentloaded' });
    const lifecycle = page.locator('app-aq-event-lifecycle');
    const archive = lifecycle.getByRole('button', { name: 'イベントをアーカイブ', exact: true });
    await expect(archive).toBeEnabled();
    await archive.focus();
    await expect(archive).toBeFocused();
    await expect(archive).toBeEnabled();
    await page.keyboard.press('Enter');
    await expect(archive).toBeFocused();
    await expect(lifecycle.getByText('公開リンクが無効になり、回答受付が停止します。', { exact: false })).toBeVisible();
    await lifecycle.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(lifecycle.getByRole('button')).toHaveCount(1);
    await expect(archive).toBeFocused();
    await archive.click();
    const confirmArchive = archive.and(lifecycle.locator('[aria-describedby="aq-event-lifecycle-confirmation"]'));
    await expect(confirmArchive).toBeEnabled();
    checkpoint('event-first-use-archive-command');
    const [archiveResponse] = await Promise.all([
      observe(page, 'PATCH', eventPath + '/lifecycle'),
      confirmArchive.press('Enter'),
    ]);
    expect(await readData<boolean>(archiveResponse, 200)).toBe(true);
    await expect(lifecycle.getByText('イベントをアーカイブしました。', { exact: true })).toBeVisible();

    const publicSurveyPath = `/api/v1/public/surveys/${code}`;
    checkpoint('event-first-use-archived-link');
    const archivedDenial = observe(audience, 'GET', publicSurveyPath);
    await audience.reload({ waitUntil: 'domcontentloaded' });
    expect((await archivedDenial).status()).toBe(404);

    checkpoint('event-first-use-restore');
    const activeCatalogue = observe(page, 'GET', '/api/events');
    await page.goto('/app/aq/manage', { waitUntil: 'domcontentloaded' });
    const activeEvents = await activeCatalogue;
    expect(activeEvents.status()).toBe(200);
    expect((await activeEvents.json() as { items: Array<{ id: string }> }).items.some(item => item.id === draft.id)).toBe(false);
    const eventLink = page.getByRole('link', { name: eventTitle, exact: true });
    await expect(eventLink).toHaveCount(0);
    await page.getByRole('button', { name: 'アーカイブ済みイベント', exact: true }).click();
    await eventLink.click();
    await expect(page).toHaveURL(new URL(managementUrl, page.url()).href);
    const restore = lifecycle.getByRole('button', { name: '下書きとして復元', exact: true });
    await restore.click();
    await expect(lifecycle.getByText('回答受付は停止したままです。', { exact: false })).toBeVisible();
    const confirmRestore = restore.and(lifecycle.locator('[aria-describedby="aq-event-lifecycle-confirmation"]'));
    await expect(confirmRestore).toBeEnabled();
    checkpoint('event-first-use-restore-command');
    const [restoreResponse] = await Promise.all([
      observe(page, 'PATCH', eventPath + '/lifecycle'),
      confirmRestore.click(),
    ]);
    expect(await readData<boolean>(restoreResponse, 200)).toBe(true);
    await expect(lifecycle.getByText('イベントを下書きとして復元しました。', { exact: true })).toBeVisible();

    checkpoint('event-first-use-restored-link');
    const restoredDenial = observe(audience, 'GET', publicSurveyPath);
    await audience.reload({ waitUntil: 'domcontentloaded' });
    expect((await restoredDenial).status()).toBe(404);
  } finally {
    await audience.close();
    await admin.close();
  }
});

test('issues and revokes Workspace survey access through Tenant grant administration', async ({ page }, testInfo) => {
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  checkpoint('workspace-grant-login');
  const email = process.env.COGLATAS_SEED_ADMIN_EMAIL;
  const password = process.env.COGLATAS_SEED_ADMIN_PASSWORD;
  if (!email?.endsWith('@example.test') || !password) throw new Error('Missing synthetic bootstrap owner credentials.');

  await page.goto('/app/login');
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  const login = observe(page, 'POST', '/api/auth/login');
  await page.getByTestId('login-submit').click();
  const signedIn = await login;
  expect(signedIn.status()).toBe(200);
  const { userId } = await signedIn.json() as { userId: string };
  expect(userId).toMatch(/^[0-9a-f-]{36}$/i);

  checkpoint('workspace-grant-create-workspace');
  const workspaceName = `AQ grant administration ${randomUUID()}`;
  await page.getByTestId('create-workspace-action').click();
  await page.getByTestId('workspace-create-name').fill(workspaceName);
  const workspaceCreation = observe(page, 'POST', '/api/workspaces');
  await page.getByRole('dialog').locator('button[type=submit]').click();
  const workspace = await readData<{ id: string; name: string }>(await workspaceCreation, 201);
  expect(workspace.name).toBe(workspaceName);
  await expect(page.getByTestId('workspace-selection-status')).toHaveText(workspaceName);
  await expect.poll(async () => {
    const status = await page.request.get('/internal/browser-smoke/authorization-outbox');
    expect(status.status()).toBe(200);
    return (await status.json() as { isSettled: boolean }).isSettled;
  }, { timeout: 25_000 }).toBe(true);

  const catalogueUrl = `/app/workspaces/${workspace.id}/survey-forms`;
  const cataloguePath = `${core}/workspaces/${workspace.id}/survey-forms`;
  const cataloguePage = await page.context().newPage();
  async function expectCatalogue(status: number) {
    const catalogue = observe(cataloguePage, 'GET', cataloguePath);
    await cataloguePage.goto(catalogueUrl);
    expect((await catalogue).status()).toBe(status);
  }
  checkpoint('workspace-grant-initial-denial');
  await expectCatalogue(404);
  await page.bringToFront();

  async function openGrantAdministration() {
    await page.goto('/app/account');
    await page.getByRole('link', { name: '権限の付与', exact: true }).click();
    await expect(page.getByRole('heading', { name: '権限の付与', exact: true })).toBeVisible();
  }
  await openGrantAdministration();
  const realtime = page.getByTestId('realtime-connection-state');
  await expect(realtime).toHaveText('Realtime updates connected.');
  const capabilityKey = 'survey.questions.edit';
  await page.getByRole('combobox', { name: '付与先', exact: true }).selectOption(userId);
  await page.getByRole('combobox', { name: '権限', exact: true }).selectOption(capabilityKey);
  await page.getByRole('combobox', { name: '適用範囲', exact: true }).selectOption(workspace.id);
  await page.getByRole('button', { name: '付与内容を確認' }).click();
  const endpoint = '/api/tenant/capability-grants';
  checkpoint('workspace-grant-issue');
  const issuance = observe(page, 'POST', endpoint);
  const grantReconnect = observe(page, 'POST', '/hubs/app/negotiate');
  await page.getByRole('button', { name: '権限を付与', exact: true }).click();
  const grant = await readData<{ id: string; subjectUserId: string; scopeId: string; capabilityKey: string }>(
    await issuance, 200);
  expect(grant).toMatchObject({ subjectUserId: userId, scopeId: workspace.id, capabilityKey });
  checkpoint('workspace-grant-issue-reconnect');
  expect((await grantReconnect).status()).toBe(200);
  await expect(realtime).toHaveText('Realtime updates connected.');
  const grantRow = () => page.getByRole('listitem').filter({ hasText: capabilityKey })
    .filter({ hasText: workspaceName });
  await expect(grantRow().getByRole('button', { name: '権限を取り消す' })).toBeVisible();
  checkpoint('workspace-grant-catalogue-access');
  await expectCatalogue(200);

  await page.bringToFront();
  await grantRow().getByRole('button', { name: '権限を取り消す' }).click();
  const revocation = observe(page, 'POST', `${endpoint}/${grant.id}/revoke`);
  checkpoint('workspace-grant-revoke');
  const revokeReconnect = observe(page, 'POST', '/hubs/app/negotiate');
  await page.getByRole('button', { name: '取り消しを確定' }).click();
  const revoked = await readData<{ id: string; revokedAt: string }>(await revocation, 200);
  expect(revoked.id).toBe(grant.id);
  expect(Number.isFinite(Date.parse(revoked.revokedAt))).toBe(true);
  checkpoint('workspace-grant-revoke-reconnect');
  expect((await revokeReconnect).status()).toBe(200);
  await expect(realtime).toHaveText('Realtime updates connected.');
  await expect(grantRow()).toContainText('取り消し済み');
  checkpoint('workspace-grant-revoked-denial');
  await expectCatalogue(404);
  await cataloguePage.close();
});
