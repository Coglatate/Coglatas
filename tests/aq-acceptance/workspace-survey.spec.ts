import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type APIResponse, type Page, type Response, type Route } from '@playwright/test';

import { csrfAwareRequest } from '../functional/helpers/csrf';

const forms = '/api/v1/core/forms';

function responseFor(page: Page, method: string, path: string): Promise<Response> {
  return page.waitForResponse(response => response.request().method() === method && new URL(response.url()).pathname === path);
}

async function read<T>(response: Response | APIResponse, status: number): Promise<T> {
  expect(response.status()).toBe(status);
  return (await response.json() as { data: T }).data;
}

async function provisionWorkspace(page: Page, checkpoint: (description: string) => void, capabilities: readonly string[]) {
  checkpoint('authenticate');
  const email = process.env.COGLATAS_SEED_ADMIN_EMAIL;
  const password = process.env.COGLATAS_SEED_ADMIN_PASSWORD;
  if (!email?.endsWith('@example.test') || !password) throw new Error('Missing synthetic bootstrap owner credentials.');

  await page.goto('/app/login', { waitUntil: 'domcontentloaded' });
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  const login = responseFor(page, 'POST', '/api/auth/login');
  await page.getByTestId('login-submit').click();
  const session = await login;
  expect(session.status()).toBe(200);
  const { userId } = await session.json() as { userId: string };
  await expect(page.getByTestId('workspace-dashboard')).toBeVisible();
  const connection = page.getByTestId('realtime-connection-state');
  await expect(connection).toHaveText('Realtime updates connected.');

  checkpoint('create-workspace');
  const workspaceName = 'Synthetic Workspace Survey ' + randomUUID();
  await page.getByTestId('create-workspace-action').click();
  await page.getByTestId('workspace-create-name').fill(workspaceName);
  const workspaceCreate = responseFor(page, 'POST', '/api/workspaces');
  // Creating a Workspace also grants membership to its creator. Wait for that
  // authorization change on this document before reviewing a capability grant.
  const workspaceAuthority = responseFor(page, 'POST', '/hubs/app/negotiate');
  await page.getByRole('dialog').locator('button[type=submit]').click();
  const workspace = await read<{ id: string; name: string }>(await workspaceCreate, 201);
  expect(workspace.name).toBe(workspaceName);
  expect((await workspaceAuthority).status()).toBe(200);
  await expect(connection).toHaveText('Realtime updates connected.');
  await page.getByTestId('workspace-switcher').selectOption(workspace.id);

  checkpoint('grant-operator');
  await page.goto('/app/account', { waitUntil: 'domcontentloaded' });
  await page.getByRole('link', { name: '権限の付与', exact: true }).click();
  await expect(page.getByRole('heading', { name: '権限の付与', exact: true })).toBeVisible();
  for (const capability of capabilities) {
    await expect(connection).toHaveText('Realtime updates connected.');
    await page.getByRole('combobox', { name: '付与先', exact: true }).selectOption(userId);
    await page.getByRole('combobox', { name: '権限', exact: true }).selectOption(capability);
    await page.getByRole('combobox', { name: '適用範囲', exact: true }).selectOption(workspace.id);
    await page.getByRole('button', { name: '付与内容を確認' }).click();
    const issuing = responseFor(page, 'POST', '/api/tenant/capability-grants');
    const refreshed = responseFor(page, 'POST', '/hubs/app/negotiate');
    await page.getByRole('button', { name: '権限を付与', exact: true }).click();
    expect(await read(await issuing, 200)).toMatchObject({ capabilityKey: capability, scopeId: workspace.id });
    expect((await refreshed).status()).toBe(200);
  }
  return { ...workspace, actorId: userId };
}

test('publishes and runs a Workspace Survey through the public response and CSV lifecycle', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  const workspace = await provisionWorkspace(page, checkpoint, [
    'survey.questions.edit', 'survey.manage', 'feedback.read.managed', 'feedback.export.aggregate',
  ]);
  await page.reload({ waitUntil: 'domcontentloaded' });
  checkpoint('open-forms');
  await page.getByTestId('mobile-nav-toggle').click();
  await page.getByTestId('mobile-navigation').locator('a[href="/app/aq/forms"]').click();
  await page.getByTestId('aq-forms-workspace').selectOption(workspace.id);

  checkpoint('create-survey');
  const draftTitle = 'Synthetic Workshop ' + randomUUID();
  const title = draftTitle + ' revised';
  const instructions = 'Select one activity.';
  const japaneseInstructions = '活動を一つ選択してください。';
  await page.getByTestId('aq-create-form').click();
  await page.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(draftTitle);
  const creatingForm = responseFor(page, 'POST', forms);
  await page.getByRole('button', { name: '下書きを作成', exact: true }).click();
  const creationResponse = await creatingForm;
  expect(creationResponse.request().postDataJSON()?.title).toBe(draftTitle);
  const form = await read<{ id: string }>(creationResponse, 201);
  const formPath = forms + '/' + form.id;
  checkpoint('save-metadata');
  const editorUrl = new URL(`/app/workspaces/${workspace.id}/survey-forms/${form.id}/edit`, page.url()).href;
  await expect(page).toHaveURL(editorUrl);
  await expect(page.getByRole('heading', { name: draftTitle, exact: true })).toBeVisible();
  await expect(page.getByTestId('realtime-connection-state')).toHaveText('Realtime updates connected.');
  checkpoint('workspace-metadata-settings-activate');
  await page.getByRole('button', { name: '設定', exact: true }).click();
  checkpoint('workspace-metadata-settings-route');
  const settingsUrl = editorUrl + '?view=settings';
  try {
    await expect(page).toHaveURL(settingsUrl);
  } catch (error) {
    // Retain only a fixed classification of the URL observed after failure.
    const observed = page.url();
    if (observed === settingsUrl) {
      checkpoint('workspace-metadata-settings-route-expected-after-failure');
    } else if (observed === editorUrl) {
      checkpoint('workspace-metadata-settings-route-editor-default');
    } else if (observed.startsWith(editorUrl + '?') || observed.startsWith(editorUrl + '#')) {
      checkpoint('workspace-metadata-settings-route-editor-other-view');
    } else {
      checkpoint('workspace-metadata-settings-route-other-page');
    }
    throw error;
  }
  checkpoint('workspace-metadata-editor-open');
  await page.getByRole('button', { name: `下書きの詳細を編集 · ${draftTitle}` }).click();
  const metadata = page.locator('form').filter({ has: page.getByRole('button', { name: '下書きの詳細を保存' }) });
  await metadata.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(title);
  await metadata.getByRole('textbox', { name: '説明（任意）', exact: true }).fill(instructions);
  await metadata.getByRole('combobox', { name: 'コンテンツの既定言語', exact: true }).selectOption('en');
  await metadata.getByRole('textbox', { name: '回答者向けの日本語の説明（任意）', exact: true }).fill(japaneseInstructions);
  checkpoint('workspace-metadata-command');
  const [editingForm] = await Promise.all([
    responseFor(page, 'PATCH', formPath + '/metadata'),
    metadata.getByRole('button', { name: '下書きの詳細を保存' }).click(),
  ]);
  expect(await read(editingForm, 200)).toMatchObject({
    id: form.id, title, description: instructions,
    contentSettings: { defaultLanguage: 'en', instructionsJa: japaneseInstructions },
  });
  checkpoint('workspace-metadata-confirm');
  await expect(page.getByText('フォームの詳細を保存しました。', { exact: true })).toBeVisible();

  checkpoint('author-questions');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(editorUrl + '?view=settings');
  await page.getByRole('button', { name: '設問', exact: true }).click();
  await expect(page).toHaveURL(editorUrl);
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: '設問の種類', exact: true }).selectOption('singleChoice');
  await page.getByRole('button', { name: '設問を追加', exact: true }).click();
  await page.getByRole('textbox', { name: '設問 1', exact: true }).fill('Choose an activity');
  await page.getByRole('textbox', { name: '選択肢 1', exact: true }).fill('Robotics');
  await page.getByRole('button', { name: '選択肢を追加', exact: true }).click();
  await page.getByRole('textbox', { name: '選択肢 2', exact: true }).fill('Drawing');

  checkpoint('save-appearance');
  await page.getByRole('button', { name: 'デザイン', exact: true }).click();
  await expect(page).toHaveURL(editorUrl + '?view=design');
  const design = page.getByRole('region', { name: 'デザイン', exact: true });
  await expect(design.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await expect(design.getByText(instructions, { exact: true })).toBeVisible();
  await design.getByRole('button', { name: 'イベント', exact: true }).click();
  await design.getByRole('button', { name: 'カスタム', exact: true }).click();
  const appearanceSaved = page.waitForResponse(response => response.request().method() === 'PUT' &&
    new URL(response.url()).pathname === formPath + '/question-draft' &&
    response.request().postDataJSON()?.appearance?.customTheme?.actionBackground === '#143C75');
  const accent = design.getByLabel('送信ボタンの背景色', { exact: true });
  await accent.fill('#143c75');
  await accent.blur();
  expect(await read(await appearanceSaved, 200)).toMatchObject({
    customTheme: { actionBackground: '#143C75' },
    questions: [{ field: { label: 'Choose an activity', options: [{ label: 'Robotics' }, { label: 'Drawing' }] } }],
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(editorUrl + '?view=design');
  await expect(design.getByLabel('送信ボタンの背景色', { exact: true })).toHaveValue(/^#143c75$/iu);
  await page.getByRole('button', { name: '設問', exact: true }).click();
  await page.getByRole('button', { name: '初回公開を確認', exact: true }).click();
  const versionPublishing = responseFor(page, 'POST', formPath + '/versions');
  await page.getByRole('button', { name: '保存した設問を公開', exact: true }).click();
  const version = await read<{ id: string; versionNo: number }>(await versionPublishing, 201);
  expect(version.versionNo).toBe(1);

  await expect(page).toHaveURL(editorUrl + '?view=publication');
  checkpoint('distribute');
  await expect(page.getByRole('button', { name: '公開管理', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const panel = page.getByRole('region', { name: '公開アンケート', exact: true });
  await panel.getByRole('combobox', { name: '保存済みの設問の版' }).selectOption(version.id);
  await panel.getByRole('button', { name: '選択した版を確認' }).click();
  await expect(panel.getByText('Choose an activity')).toBeVisible();
  await expect(panel.getByText('Robotics')).toBeVisible();
  const publishing = responseFor(page, 'PUT', formPath + '/workspace-publication');
  await panel.getByRole('button', { name: '公開を確定' }).click();
  expect(await read(await publishing, 200)).toMatchObject({
    formVersionId: version.id, receptionOpen: true, hasActivePublicCode: false,
  });
  const reviewSetting = panel.getByRole('button', { name: '送信前に回答の確認を求める', exact: true });
  await expect(reviewSetting).toHaveAttribute('aria-pressed', 'false');
  const requireReview = responseFor(page, 'PATCH', formPath + '/workspace-publication/reception');
  await reviewSetting.click();
  expect(await read(await requireReview, 200)).toMatchObject({ requiresConfirmation: true });
  await expect(reviewSetting).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('button', { name: '回答リンクとQRコードを表示' })).toHaveCount(0);
  await panel.getByRole('button', { name: '回答リンクを発行' }).click();
  await panel.getByRole('button', { name: 'リンクの発行を確定' }).click();
  const link = panel.getByRole('textbox', { name: '回答URL' });
  await expect(link).toHaveValue(/\/app\/aq\/surveys\/[0-9a-f]{64}$/u);
  const url = new URL(await link.inputValue());
  expect(url.origin).toBe(new URL(page.url()).origin);
  const qr = panel.getByRole('img', { name: 'アンケート回答ページのQRコード' });
  await expect(qr).toHaveJSProperty('complete', true);
  await expect(qr).not.toHaveJSProperty('naturalWidth', 0);
  const downloadingQr = page.waitForEvent('download');
  await panel.getByRole('button', { name: 'QR画像 PNGを保存' }).click();
  const png = await downloadingQr;
  expect(png.suggestedFilename()).toBe('survey-qr.png');
  const pngBytes = await readFile(await png.path());
  expect('data:image/png;base64,' + pngBytes.toString('base64')).toBe(await qr.getAttribute('src'));

  checkpoint('submit-public');
  const guest = await browser.newPage({ locale: 'ja-JP' });
  const lateGuest = await browser.newPage({ locale: 'ja-JP' });
  try {
    await guest.goto(url.href, { waitUntil: 'domcontentloaded' });
    await expect(guest.getByRole('heading', { name: title })).toBeVisible();
    const description = guest.locator('app-aq-description');
    await expect(description).toHaveAttribute('lang', 'ja');
    await expect(description.getByText(japaneseInstructions, { exact: true })).toBeVisible();
    const reviewAnswers = guest.getByRole('button', { name: '回答を確認', exact: true });
    await expect(reviewAnswers).toHaveCSS('background-color', 'rgb(20, 60, 117)');
    const robotics = guest.getByRole('radio', { name: 'Robotics', exact: true });
    await robotics.check();
    await guest.getByRole('combobox', { name: '表示言語', exact: true }).selectOption('en');
    await expect(description).toHaveAttribute('lang', 'en');
    await expect(description.getByText(instructions, { exact: true })).toBeVisible();
    await expect(guest.getByText('Authorized staff can see your answers. Keep personal information out of written responses.', { exact: true })).toBeVisible();
    await expect(robotics).toBeChecked();
    await guest.getByRole('combobox', { name: 'Display language', exact: true }).selectOption('ja');
    await expect(description.getByText(japaneseInstructions, { exact: true })).toBeVisible();
    await expect(robotics).toBeChecked();
    await reviewAnswers.click();
    const review = guest.getByRole('region', { name: '回答を確認', exact: true });
    await expect(review.getByText('Robotics', { exact: true })).toBeVisible();
    const submissionPath = '/api/v1/public/surveys/' + url.pathname.split('/').at(-1) + '/submissions';
    const submitting = responseFor(guest, 'POST', submissionPath);
    await review.getByRole('button', { name: 'この内容で送信', exact: true }).click();
    expect(await read(await submitting, 201)).toMatchObject({ accepted: true });

    const skipReview = responseFor(page, 'PATCH', formPath + '/workspace-publication/reception');
    await reviewSetting.click();
    expect((await skipReview).status()).toBe(200);
    await expect(reviewSetting).toHaveAttribute('aria-pressed', 'false');

    checkpoint('view-results');
    await page.getByRole('button', { name: '回答', exact: true }).click();
    await expect(page).toHaveURL(editorUrl + '?view=responses');
    const responses = page.getByRole('region', { name: '回答', exact: true });
    await expect(responses.getByRole('status').filter({ hasText: /^全 1 件中 1 件の回答$/u })).toBeVisible();
    await responses.getByRole('button', { name: '回答を見る', exact: true }).click();
    const responseDetails = responses.getByRole('region', { name: '回答の詳細' });
    await expect(responseDetails).toContainText('Robotics');
    const metadata = responseDetails.locator('.response-metadata');
    await expect(metadata.locator('dt')).toHaveText(['回答 ID', '回答日時', '設問の版', '状態']);
    await expect(metadata.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/u);

    await page.getByRole('button', { name: '集計', exact: true }).click();
    await expect(page).toHaveURL(editorUrl + '?view=analytics');
    const analytics = page.getByRole('region', { name: '集計', exact: true });
    await expect(analytics.getByText('1 件の回答', { exact: true })).toBeVisible();
    await expect(analytics.getByRole('region', { name: '日別の回答数（UTC）' })).toContainText('1');

    checkpoint('view-date-filtered-results');
    await analytics.getByLabel('回答日（開始）', { exact: true }).fill('2099-01-01');
    const filteredSummary = page.waitForResponse(response => {
      const endpoint = new URL(response.url());
      return response.request().method() === 'GET' &&
        endpoint.pathname === formPath + '/workspace-publication/summary' && endpoint.searchParams.has('submittedFrom');
    });
    await analytics.getByRole('button', { name: '絞り込む', exact: true }).click();
    const filtered = await filteredSummary;
    expect(await read(filtered, 200)).toMatchObject({ responses: 0, canExportAggregate: true });
    const publicationId = new URL(filtered.url()).searchParams.get('versionId');
    expect(publicationId).toMatch(/^[a-f\d-]{36}$/iu);
    await expect(analytics.getByText('日付の絞り込みは集計にのみ適用されます。', { exact: false })).toBeVisible();

    checkpoint('request-export');
    const exportPath = formPath + '/workspace-publication/exports';
    const preparing = responseFor(page, 'POST', exportPath);
    await analytics.getByRole('button', { name: 'CSVを準備', exact: true }).click();
    const preparedExport = await preparing;
    expect([...new URL(preparedExport.url()).searchParams]).toEqual([['versionId', publicationId]]);
    const { exportRequestId } = await read<{ exportRequestId: string }>(preparedExport, 202);
    checkpoint('generate-export');
    const requestPath = exportPath + '/' + exportRequestId;
    const running = responseFor(page, 'POST', requestPath + '/retry');
    await analytics.getByRole('button', { name: 'CSVを生成・再試行' }).click();
    expect(await read(await running, 200)).toMatchObject({ state: 'ready' });
    checkpoint('issue-export-grant');
    const grantPath = requestPath + '/download-grants';
    const granting = responseFor(page, 'POST', grantPath);
    const readingContent = page.waitForResponse(response => {
      const path = new URL(response.url()).pathname;
      return response.request().method() === 'GET' && path.startsWith(grantPath + '/') && path.endsWith('/content');
    });
    const downloading = page.waitForEvent('download');
    await analytics.getByRole('button', { name: 'CSVをダウンロード', exact: true }).click();
    const { grantId } = await read<{ grantId: string }>(await granting, 201);
    checkpoint('receive-export-content');
    const content = await readingContent;
    expect(new URL(content.url()).pathname).toBe(grantPath + '/' + grantId + '/content');
    expect(content.status()).toBe(200);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    // Browser response inspection can omit the UTF-8 BOM present in the download.
    const receivedText = decoder.decode(await content.body());
    expect(receivedText.includes('Choose an activity')).toBe(true);
    expect(receivedText.includes('Robotics')).toBe(true);
    checkpoint('save-export-download');
    const csv = await downloading;
    expect(csv.suggestedFilename()).toBe('workspace-survey.csv');
    expect(await csv.failure()).toBeNull();
    const savedBytes = await readFile(await csv.path());
    expect(savedBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    expect(decoder.decode(savedBytes) === receivedText).toBe(true);
    await csv.delete();

    checkpoint('close-reception');
    await page.getByRole('button', { name: '公開管理', exact: true }).click();
    await lateGuest.goto(url.href, { waitUntil: 'domcontentloaded' });
    await lateGuest.getByRole('radio', { name: 'Drawing', exact: true }).check();
    await expect(lateGuest.getByRole('button', { name: '送信', exact: true })).toBeEnabled();
    await panel.getByRole('button', { name: '回答受付を終了', exact: true }).click();
    const closing = responseFor(page, 'PATCH', formPath + '/workspace-publication/reception');
    await panel.getByRole('button', { name: '受付状態の変更を確定' }).click();
    expect(await read(await closing, 200)).toMatchObject({ receptionOpen: false });
    const rejected = responseFor(lateGuest, 'POST', submissionPath);
    await lateGuest.getByRole('button', { name: '送信', exact: true }).click();
    expect((await rejected).status()).toBe(409);
    await expect(lateGuest.getByRole('alert')).toContainText('このアンケートの受付は停止中です。');
    await guest.reload({ waitUntil: 'domcontentloaded' });
    await expect(guest.getByText('このアンケートの受付は停止中です。', { exact: true })).toBeVisible();
    await expect(guest.getByRole('button', { name: '送信', exact: true })).toHaveCount(0);
    checkpoint('archive-workspace-form');
    await page.bringToFront();
    await page.goto('/app/aq/forms', { waitUntil: 'domcontentloaded' });
    await page.getByTestId('aq-forms-workspace').selectOption(workspace.id);
    const cataloguePath = `/api/v1/core/workspaces/${workspace.id}/survey-forms`;
    const lifecyclePath = `${cataloguePath}/${form.id}/lifecycle`;
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    checkpoint('workspace-archive-review');
    await page.getByRole('button', { name: `フォームをアーカイブ · ${title}`, exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: `フォームをアーカイブ · ${title}`, exact: true });
    checkpoint('workspace-archive-dialog');
    await expect(confirmation).toBeVisible();
    checkpoint('workspace-archive-command');
    const [archiving] = await Promise.all([
      responseFor(page, 'PATCH', lifecyclePath),
      confirmation.getByRole('button', { name: 'フォームをアーカイブ', exact: true }).click(),
    ]);
    expect(archiving.request().postDataJSON()).toMatchObject({ state: 'archived', expectedRevision: expect.any(String) });
    expect(await read(archiving, 200)).toBe(true);
    checkpoint('workspace-archive-confirm');
    await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(0);
    const publicForm = submissionPath.slice(0, -'/submissions'.length);
    expect((await guest.request.get(publicForm)).status()).toBe(404);

    checkpoint('restore-workspace-form');
    await page.getByRole('combobox', { name: 'フォームの状態', exact: true }).selectOption('archived');
    const [archivedCatalogue] = await Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        return response.request().method() === 'GET' &&
          url.pathname === cataloguePath &&
          url.searchParams.get('state') === 'archived';
      }),
      page.getByRole('button', { name: '絞り込む', exact: true }).click(),
    ]);
    const archivedForms = await read<{ items: { id: string }[] }>(archivedCatalogue, 200);
    expect(archivedForms.items).toContainEqual(expect.objectContaining({ id: form.id }));
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    checkpoint('workspace-archive-summary');
    await page.getByRole('button', { name: `フォームの履歴 · ${title}`, exact: true }).click();
    const history = page.locator('app-aq-form-history');
    await expect(history.getByText('フォームをアーカイブ', { exact: false })).toBeVisible();
    const archivedSummary = responseFor(page, 'GET', formPath + '/workspace-publication/summary');
    await history.getByRole('button', { name: 'アーカイブ済みの回答集計', exact: true }).click();
    const archivedResponse = await archivedSummary;
    expect(new URL(archivedResponse.url()).searchParams.get('archivedHistory')).toBe('true');
    expect(await read(await archivedResponse, 200)).toMatchObject({ responses: 1, canExportAggregate: false });
    await expect(history.getByRole('status').filter({ hasText: '送信済みの回答 1 件' })).toBeVisible();
    checkpoint('workspace-restore-command');
    await page.getByRole('button', { name: `フォームを復元 · ${title}`, exact: true }).click();
    const restoration = page.getByRole('dialog', { name: `フォームを復元 · ${title}`, exact: true });
    const [restoring] = await Promise.all([
      responseFor(page, 'PATCH', lifecyclePath),
      restoration.getByRole('button', { name: 'フォームを復元', exact: true }).click(),
    ]);
    expect(await read(restoring, 200)).toBe(true);
    checkpoint('workspace-restore-confirm');
    await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '絞り込みを解除', exact: true }).click();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    expect(await read(await page.request.get(formPath + '/workspace-publication'), 200)).toMatchObject({
      receptionOpen: false,
    });
  } finally {
    await Promise.all([guest.close(), lateGuest.close()]);
  }
});

test('follows published conditional Workspace Survey routes and drops abandoned answers', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  const workspace = await provisionWorkspace(page, checkpoint, ['survey.questions.edit', 'survey.manage']);
  const write = async <T>(method: string, path: string, data: unknown, status = 200) =>
    read<T>(await csrfAwareRequest(page.request, method, path, { data }), status);

  checkpoint('publish-branch-version');
  const form = await write<{ id: string; versionNo: number }>('POST', forms, {
    owner: { scopeType: 'workspace', scopeId: workspace.id }, purpose: 'survey', title: 'Synthetic conditional paths',
  }, 201);
  const formPath = `${forms}/${form.id}`;
  const fields = [
    { fieldKey: 'path', label: 'Choose a route', type: 'singleChoice', required: true, options: [
      { optionKey: 'short', label: 'Short route' }, { optionKey: 'long', label: 'Long route' },
    ] },
    { fieldKey: 'detail', label: 'Route details', type: 'text', required: true },
    { fieldKey: 'final', label: 'Final note', type: 'text', required: true },
  ];
  const draft = await write<{ revision: number }>('PUT', formPath + '/question-draft', {
    expectedVersionNo: 0, fields, branch: { rules: [{
      fieldKey: 'path',
      transitions: [{
        condition: { kind: 'comparison', fieldKey: 'path', comparison: 'equal', operand: 'short' },
        destination: { kind: 'question', key: 'final' },
      }],
    }] },
  });
  const version = await write<{ id: string; versionNo: number }>('POST', formPath + '/versions', {
    expectedVersionNo: form.versionNo, action: 'publish', expectedDraftRevision: draft.revision,
  }, 201);
  const publicationPath = formPath + '/workspace-publication';
  const publication = await write<{ versionNo: number }>('PUT', publicationPath, {
    formVersionId: version.id, expectedVersionNo: 0,
  });
  const { entryRef } = await write<{ entryRef: string }>('POST', publicationPath + '/public-code/rotate', {
    expectedVersionNo: publication.versionNo,
  });

  const url = new URL(`/app/aq/surveys/${entryRef}`, page.url());
  const submissionPath = `/api/v1/public/surveys/${entryRef}/submissions`;
  const shared = await browser.newContext({ locale: 'ja-JP' });
  const long = await shared.newPage();
  const duplicate = await shared.newPage();
  const changed = await browser.newPage({ locale: 'ja-JP' });
  const next = (guest: Page) => guest.getByRole('button', { name: '次のページ', exact: true }).click();
  const previous = (guest: Page) => guest.getByRole('button', { name: '前のページ', exact: true }).click();
  const submit = async (guest: Page, expectedKeys: readonly string[]) => {
    const submitting = responseFor(guest, 'POST', submissionPath);
    await guest.getByRole('button', { name: '送信', exact: true }).click();
    const response = await submitting;
    const body = response.request().postDataJSON() as { answers: { fieldKey: string }[] };
    expect(body.answers.map(answer => answer.fieldKey)).toEqual(expectedKeys);
    expect(await read(response, 201)).toMatchObject({ accepted: true });
  };

  try {
    checkpoint('complete-long-branch');
    await long.goto(url.href, { waitUntil: 'domcontentloaded' });
    await long.getByRole('radio', { name: 'Long route', exact: true }).check();
    await next(long);
    const required = long.getByRole('textbox', { name: 'Route details', exact: true });
    await expect(required).toBeVisible();
    await next(long);
    await expect(required).toBeVisible();
    await expect(long.getByRole('textbox', { name: 'Final note', exact: true })).toHaveCount(0);
    await required.fill('Details on the active branch');
    await next(long);
    await long.getByRole('textbox', { name: 'Final note', exact: true }).fill('Completed long route');

    checkpoint('prepare-same-browser-tab');
    await duplicate.goto(url.href, { waitUntil: 'domcontentloaded' });
    await duplicate.getByRole('radio', { name: 'Short route', exact: true }).check();
    await next(duplicate);
    await duplicate.getByRole('textbox', { name: 'Final note', exact: true }).fill('Duplicate browser response');
    await submit(long, ['path', 'detail', 'final']);
    await expect(long.getByText('視聴者向けフォームの回答を受け付けました', { exact: false })).toBeVisible();

    checkpoint('suppress-duplicate-from-open-tab');
    const duplicateSubmissions: string[] = [];
    duplicate.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === submissionPath)
        duplicateSubmissions.push(request.url());
    });
    await duplicate.getByRole('button', { name: '送信', exact: true }).click();
    await expect(duplicate.getByText('このブラウザーでは、このアンケートの回答を送信済みです。', { exact: true })).toBeFocused();
    expect(duplicateSubmissions).toEqual([]);

    checkpoint('change-path-and-complete-short-branch');
    await changed.goto(url.href, { waitUntil: 'domcontentloaded' });
    await changed.getByRole('radio', { name: 'Long route', exact: true }).check();
    await next(changed);
    await changed.getByRole('textbox', { name: 'Route details', exact: true }).fill('Abandoned branch answer');
    await previous(changed);
    await changed.getByRole('radio', { name: 'Short route', exact: true }).check();
    await next(changed);
    await expect(changed.getByRole('textbox', { name: 'Route details', exact: true })).toHaveCount(0);
    const final = changed.getByRole('textbox', { name: 'Final note', exact: true });
    await expect(final).toBeVisible();
    await previous(changed);
    await expect(changed.getByRole('radio', { name: 'Short route', exact: true })).toBeChecked();
    await next(changed);
    await final.fill('Completed short route');
    await submit(changed, ['path', 'final']);

    checkpoint('compare-workspace-question-versions');
    const currentDraft = await read<{ revision: number }>(await page.request.get(formPath + '/question-draft'), 200);
    const refreshed = await write<{ revision: number }>('PUT', formPath + '/question-draft', {
      expectedVersionNo: currentDraft.revision,
      fields: fields.map(field => field.fieldKey === 'final' ? { ...field, label: 'Final reflection' } : field),
    });
    const replacement = await write<{ id: string }>('POST', formPath + '/versions', {
      expectedVersionNo: version.versionNo + 1, expectedDraftRevision: refreshed.revision, action: 'publish',
      changeReason: 'Revise the wording of the final question',
    }, 201);
    await page.goto(`/app/workspaces/${workspace.id}/survey-forms/${form.id}/edit?view=publication`);
    const panel = page.getByRole('region', { name: '公開アンケート', exact: true });
    await panel.getByRole('combobox', { name: '保存済みの設問の版' }).selectOption(replacement.id);
    await panel.getByRole('button', { name: '選択した版を確認', exact: true }).click();
    const activeVersion = panel.getByRole('region', { name: '第1版（公開中）', exact: true });
    const selectedVersion = panel.getByRole('region', { name: '第2版（選択中）', exact: true });
    await expect(activeVersion.getByText('Final note')).toBeVisible();
    await expect(selectedVersion.getByText('Final reflection')).toBeVisible();
    expect(await panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await panel.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(selectedVersion).toHaveCount(0);
  } finally {
    await Promise.all([shared.close(), changed.close()]);
  }
});

test('reviews and revokes a published Workspace Survey header image', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  const workspace = await provisionWorkspace(page, checkpoint, ['survey.questions.edit', 'survey.manage']);
  const title = 'Synthetic header review ' + randomUUID();
  const form = await read<{ id: string }>(await csrfAwareRequest(page.request, 'POST', forms, {
    data: { owner: { scopeType: 'workspace', scopeId: workspace.id }, purpose: 'survey', title },
  }), 201);
  const formPath = forms + '/' + form.id;
  const draftPath = formPath + '/question-draft';
  await read(await csrfAwareRequest(page.request, 'PUT', draftPath, {
    data: { expectedVersionNo: 0, fields: [{ fieldKey: 'feedback', label: 'Feedback', type: 'text', required: true }] },
  }), 200);

  checkpoint('review-header-draft');
  await page.goto(`/app/workspaces/${workspace.id}/survey-forms/${form.id}/edit?view=design`);
  const design = page.getByRole('region', { name: 'デザイン', exact: true });
  const picker = design.locator('app-aq-design-image-picker');
  const filesListed = responseFor(page, 'GET', '/api/files');
  await picker.locator('summary').click();
  expect((await filesListed).status()).toBe(200);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 100;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#145b9c';
    context.fillRect(0, 0, 200, 100);
    context.fillStyle = '#fac66b';
    context.fillRect(40, 20, 120, 60);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const input = picker.locator('input[type=file]');
  await expect(input).toBeEnabled();
  const uploaded = responseFor(page, 'POST', '/api/files');
  await input.setInputFiles({
    name: 'synthetic-header.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  });
  const uploadedFile = await uploaded;
  expect(uploadedFile.status()).toBe(200);
  const source = await uploadedFile.json() as { fileObjectId: string; ownerId: string };
  expect(source.ownerId).toBe(workspace.id);
  const details = picker.locator('details');
  if (!await details.evaluate(element => (element as HTMLDetailsElement).open)) {
    await details.locator('summary').click();
  }
  const fileSelect = picker.getByRole('combobox', { name: 'ワークスペースの画像' });
  await expect(fileSelect.locator('option[value="' + source.fileObjectId + '"]')).toBeAttached();
  if (await fileSelect.inputValue() !== source.fileObjectId) await fileSelect.selectOption(source.fileObjectId);
  const versionSelect = picker.locator('select').filter({ has: page.locator('option', { hasText: '版を選択' }) });
  await expect(versionSelect.locator('option')).toHaveCount(2);
  await expect(versionSelect).toBeVisible();
  await versionSelect.selectOption({ index: 1 });
  const fileVersionId = await versionSelect.inputValue();
  await expect(picker.locator('img')).toHaveJSProperty('complete', true);
  await picker.getByRole('spinbutton', { name: '左', exact: true }).fill('25');
  await picker.getByRole('combobox', { name: '配置', exact: true }).selectOption('end');
  const alt = 'Synthetic blue and gold banner';
  await picker.getByRole('textbox', { name: '代替テキスト', exact: true }).fill(alt);
  const saving = responseFor(page, 'PUT', draftPath);
  await picker.getByRole('button', { name: '下書きでこの画像を使用', exact: true }).click();
  expect(await read(await saving, 200)).toMatchObject({
    header: { selection: { placement: 'end', alternativeText: alt, crop: { left: .25, width: .75 } } },
  });
  const restoringDraft = responseFor(page, 'GET', draftPath);
  const restoringImage = responseFor(page, 'GET',
    formPath + '/design-image-candidates/' + source.fileObjectId + '/versions/' + fileVersionId);
  await page.reload({ waitUntil: 'domcontentloaded' });
  expect(await read(await restoringDraft, 200)).toMatchObject({ header: { selection: { alternativeText: alt } } });
  expect((await restoringImage).status()).toBe(200);
  await expect(design.getByRole('img', { name: alt, exact: true })).toBeVisible();

  checkpoint('publish-header');
  await page.getByRole('button', { name: '設問', exact: true }).click();
  await page.getByRole('button', { name: '初回公開を確認', exact: true }).click();
  const versionPublishing = responseFor(page, 'POST', formPath + '/versions');
  await page.getByRole('button', { name: '保存した設問を公開', exact: true }).click();
  const version = await read<{ id: string }>(await versionPublishing, 201);
  const panel = page.getByRole('region', { name: '公開アンケート', exact: true });
  await panel.getByRole('combobox', { name: '保存済みの設問の版' }).selectOption(version.id);
  await panel.getByRole('button', { name: '選択した版を確認', exact: true }).click();
  const reviewingHeader = responseFor(page, 'GET', formPath + '/workspace-publication/header-review');
  await panel.getByRole('button', { name: 'ヘッダー画像を確認', exact: true }).click();
  expect((await reviewingHeader).status()).toBe(200);
  const reviewed = panel.getByRole('img', { name: alt, exact: true });
  await expect(reviewed).toHaveJSProperty('naturalWidth', 150);
  const publicationPath = formPath + '/workspace-publication';
  const publishing = responseFor(page, 'PUT', publicationPath);
  await panel.getByRole('button', { name: '画像を含めて公開を確定', exact: true }).click();
  const published = await read<{ headerImageRef: string }>(await publishing, 200);
  expect(published.headerImageRef).toMatch(/^[a-f\d-]{36}$/iu);
  await panel.getByRole('button', { name: '回答リンクを発行' }).click();
  const issuing = responseFor(page, 'POST', publicationPath + '/public-code/rotate');
  await panel.getByRole('button', { name: 'リンクの発行を確定' }).click();
  expect((await issuing).status()).toBe(200);
  const sharing = panel.getByRole('button', { name: '回答リンクとQRコードを表示' });
  await expect(sharing).toBeVisible();
  if (await sharing.getAttribute('aria-expanded') === 'false') await sharing.click();
  const link = panel.getByRole('textbox', { name: '回答URL' });
  await expect(link).toHaveValue(/\/app\/aq\/surveys\/[0-9a-f]{64}$/u);
  const url = new URL(await link.inputValue());

  checkpoint('render-header');
  const guest = await browser.newPage({ locale: 'ja-JP' });
  try {
    const formResponse = responseFor(guest, 'GET', '/api/v1/public/surveys/' + url.pathname.split('/').at(-1));
    await guest.goto(url.href);
    expect(await read(await formResponse, 200)).toMatchObject({
      headerImage: { id: published.headerImageRef, alternativeText: alt, placement: 'end' },
    });
    const image = guest.getByRole('img', { name: alt, exact: true });
    await expect(image).toHaveJSProperty('naturalWidth', 150);
    await expect(image).toHaveAttribute('data-placement', 'end');
    const originalImageUrl = new URL((await image.getAttribute('src'))!, url);
    const delivered = await guest.request.get(originalImageUrl.href);
    expect(delivered.status()).toBe(200);
    expect(delivered.headers()['cache-control']).toContain('no-store');
    expect(delivered.headers()['content-type']).toContain('image/webp');
    const direct = await guest.request.get(new URL('/api/files/' + source.fileObjectId + '/download', url).href);
    expect(direct.status()).toBe(401);

    await panel.getByRole('button', { name: '回答リンクを更新', exact: true }).click();
    const rotating = responseFor(page, 'POST', publicationPath + '/public-code/rotate');
    await panel.getByRole('button', { name: 'リンクの更新を確定', exact: true }).click();
    expect((await rotating).status()).toBe(200);
    await expect(link).not.toHaveValue(url.href);
    const rotatedUrl = new URL(await link.inputValue());
    expect((await guest.request.get(originalImageUrl.href)).status()).toBe(404);
    await guest.goto(rotatedUrl.href);
    await expect(image).toHaveJSProperty('naturalWidth', 150);
    const rotatedImageUrl = new URL((await image.getAttribute('src'))!, rotatedUrl);
    expect(rotatedImageUrl.pathname).not.toBe(originalImageUrl.pathname);

    checkpoint('revoke-header');
    await panel.getByRole('button', { name: '公開ヘッダー画像を取り消す', exact: true }).click();
    const revoking = responseFor(page, 'DELETE', publicationPath + '/header');
    await panel.getByRole('button', { name: '画像公開の取り消しを確定', exact: true }).click();
    const revoked = await read<{ formVersionId: string; headerImageRef?: string }>(await revoking, 200);
    expect(revoked.formVersionId).toBe(version.id);
    expect(revoked.headerImageRef ?? null).toBeNull();
    expect((await guest.request.get(originalImageUrl.href)).status()).toBe(404);
    expect((await guest.request.get(rotatedImageUrl.href)).status()).toBe(404);
    await guest.reload();
    await expect(guest.getByRole('heading', { name: title })).toBeVisible();
    await expect(guest.getByRole('img', { name: alt })).toHaveCount(0);
  } finally {
    await guest.close();
  }
});

test('preserves independent Workspace edits, resolves competing changes and rechecks publication', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
  const workspace = await provisionWorkspace(page, checkpoint, ['survey.questions.edit', 'survey.manage']);
  const origin = new URL(page.url()).origin;
  const editor = await browser.newPage({ baseURL: origin, locale: 'ja-JP', viewport: page.viewportSize() });
  try {
    checkpoint('collaboration-invite');
    const editorEmail = `aq-collaborator-${randomUUID()}@example.test`;
    await page.goto('/app/admin/invites', { waitUntil: 'domcontentloaded' });
    await page.getByTestId('invite-admin-open-create').click();
    const invite = page.getByRole('dialog', { name: 'Create invite' });
    await invite.getByRole('combobox', { name: 'Workspace' }).selectOption(workspace.id);
    await invite.getByRole('combobox', { name: 'Role' }).selectOption({ label: 'Member' });
    await invite.getByTestId('invite-admin-email').fill(editorEmail);
    const inviting = responseFor(page, 'POST', '/api/admin/invites');
    await invite.getByRole('button', { name: 'Create invite', exact: true }).click();
    expect((await inviting).status()).toBe(200);
    const link = page.getByTestId('invite-admin-url');
    await expect(link).not.toBeEmpty();
    const invitationUrl = new URL((await link.textContent())!.trim(), origin);
    expect(invitationUrl.origin).toBe(origin);
    await editor.goto(invitationUrl.href, { waitUntil: 'domcontentloaded' });
    await expect(editor.getByTestId('invite-email')).toHaveValue(editorEmail);
    await editor.getByTestId('invite-display-name').fill('Synthetic Workspace Editor');
    const password = 'AqCollaborator!' + randomUUID();
    await editor.getByTestId('invite-password').fill(password);
    await editor.getByTestId('invite-confirm-password').fill(password);
    const joining = responseFor(editor, 'POST', '/api/invites/accept');
    await editor.getByTestId('invite-submit').click();
    const joined = await joining;
    expect(joined.status()).toBe(200);
    const { userId } = await joined.json() as { userId: string };
    expect(userId).not.toBe(workspace.actorId);
    await expect(editor.getByTestId('workspace-dashboard')).toBeVisible();
    await editor.reload({ waitUntil: 'domcontentloaded' });
    const editorConnection = editor.getByTestId('realtime-connection-state');
    await expect(editorConnection).toHaveText('Realtime updates connected.');

    const roleRefresh = responseFor(editor, 'POST', '/hubs/app/negotiate');
    const memberPath = '/api/workspaces/' + workspace.id + '/members/' + userId;
    const membership = await csrfAwareRequest(page.request, 'PATCH', memberPath, { data: { role: 1, status: 1 } });
    expect(membership.status()).toBe(200);
    expect((await roleRefresh).status()).toBe(200);
    await expect(editorConnection).toHaveText('Realtime updates connected.');

    checkpoint('collaboration-grant');
    await page.goto('/app/account', { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: '権限の付与', exact: true }).click();
    await page.getByRole('combobox', { name: '付与先', exact: true }).selectOption(userId);
    await page.getByRole('combobox', { name: '権限', exact: true }).selectOption('survey.questions.edit');
    await page.getByRole('combobox', { name: '適用範囲', exact: true }).selectOption(workspace.id);
    await page.getByRole('button', { name: '付与内容を確認' }).click();
    const grantPath = '/api/tenant/capability-grants';
    const grant = responseFor(page, 'POST', grantPath);
    const grantReconnect = responseFor(editor, 'POST', '/hubs/app/negotiate');
    await page.getByRole('button', { name: '権限を付与', exact: true }).click();
    const access = await read<{ id: string }>(await grant, 200);
    expect((await grantReconnect).status()).toBe(200);
    await expect(editorConnection).toHaveText('Realtime updates connected.');

    checkpoint('collaboration-create');
    const routeRoot = '/app/workspaces/' + workspace.id + '/survey-forms/';
    await page.goto(routeRoot + 'new', { waitUntil: 'domcontentloaded' });
    const title = 'Synthetic collaborative survey ' + randomUUID();
    await page.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(title);
    const creation = responseFor(page, 'POST', forms);
    await page.getByRole('button', { name: '下書きを作成', exact: true }).click();
    const { id } = await read<{ id: string }>(await creation, 201);
    const editorUrl = new URL(routeRoot + id + '/edit', origin).href;
    const draftPath = forms + '/' + id + '/question-draft';
    const patchPath = draftPath + '/questions';
    const versionsPath = forms + '/' + id + '/versions';
    const question = (actor: Page, index: number) => actor.getByRole('textbox', { name: '設問 ' + index, exact: true });
    const add = page.getByRole('button', { name: '自由記述の設問を追加', exact: true });
    await expect(page).toHaveURL(editorUrl);
    await add.click();
    await question(page, 1).fill('Initial question one');
    await add.click();
    const seeded = page.waitForResponse(response => {
      const request = response.request();
      const path = new URL(response.url()).pathname;
      if (request.method() === 'PUT' && path === draftPath) {
        return request.postDataJSON()?.fields?.some((field: { label: string }) => field.label === 'Initial question two');
      }
      return request.method() === 'PATCH' && path === patchPath &&
        request.postDataJSON()?.field?.label === 'Initial question two';
    });
    await question(page, 2).fill('Initial question two');
    type Draft = { revision: number; questions: { field: { label: string }; versionNo: number }[] };
    expect((await seeded).status()).toBe(200);
    const initial = await read<Draft>(await page.request.get(draftPath), 200);
    expect(initial.questions.map(({ field }) => field.label)).toEqual(['Initial question one', 'Initial question two']);
    await editor.getByTestId('workspace-switcher').selectOption(workspace.id);
    await editor.goto(editorUrl, { waitUntil: 'domcontentloaded' });
    await expect(question(editor, 1)).toHaveValue('Initial question one');

    const ownerPresence = page.getByRole('region', { name: '共同編集者' });
    const editorPresence = editor.getByRole('region', { name: '共同編集者' });
    await expect(ownerPresence.getByRole('listitem')).toContainText('Synthetic Workspace Editor', { timeout: 25_000 });
    await expect(editorPresence.getByRole('listitem')).toHaveCount(1, { timeout: 25_000 });

    checkpoint('collaboration-independent');
    const liveSave = responseFor(page, 'PATCH', patchPath);
    await question(page, 1).fill('Question delivered while connected');
    expect((await liveSave).status()).toBe(200);
    await expect(question(editor, 1)).toHaveValue('Question delivered while connected', { timeout: 25_000 });
    await expect(editorConnection).toHaveText('Realtime updates connected.');

    const savingFirst = responseFor(page, 'PATCH', patchPath);
    const savingSecond = responseFor(editor, 'PATCH', patchPath);
    await Promise.all([
      question(page, 1).fill('Question one by publisher'),
      question(editor, 2).fill('Question two by editor'),
    ]);
    for (const saved of await Promise.all([savingFirst, savingSecond])) expect(saved.status()).toBe(200);
    const expected = ['Question one by publisher', 'Question two by editor'];
    const independentlySaved = await read<Draft>(await page.request.get(draftPath), 200);
    expect(independentlySaved.questions.map(({ field }) => field.label)).toEqual(expected);

    checkpoint('collaboration-competition');
    await Promise.all([page, editor].flatMap(actor => [
      expect(question(actor, 1)).toHaveValue(expected[0], { timeout: 25_000 }),
      expect(question(actor, 2)).toHaveValue(expected[1], { timeout: 25_000 }),
    ]));
    // Both requests must leave with the same question version for this race.
    const raceReady = Promise.withResolvers<void>();
    const isQuestionPatch = (url: URL) => url.pathname === patchPath;
    const competing: Response[] = [];
    let writesWaiting = 0;
    const releaseTogether = async (route: Route) => {
      if (route.request().method() === 'PATCH') {
        if (++writesWaiting === 2) raceReady.resolve();
        await raceReady.promise;
      }
      await route.continue();
    };
    const candidates = ['Competing publisher title', 'Competing editor title'];
    await Promise.all([page.route(isQuestionPatch, releaseTogether), editor.route(isQuestionPatch, releaseTogether)]);
    try {
      const publisherSave = responseFor(page, 'PATCH', patchPath);
      const editorSave = responseFor(editor, 'PATCH', patchPath);
      await Promise.all([question(page, 1).fill(candidates[0]), question(editor, 1).fill(candidates[1])]);
      competing.push(...await Promise.all([publisherSave, editorSave]));
    } finally {
      raceReady.resolve();
      await Promise.all([page.unroute(isQuestionPatch, releaseTogether), editor.unroute(isQuestionPatch, releaseTogether)]);
    }
    const expectedQuestionVersion = independentlySaved.questions[0].versionNo;
    expect(competing.map(result => result.request().postDataJSON()?.expectedVersionNo))
      .toEqual([expectedQuestionVersion, expectedQuestionVersion]);
    expect(competing.map(result => result.status()).sort()).toEqual([200, 409]);
    const conflictIndex = competing[0].status() === 409 ? 0 : 1;
    const conflicted = conflictIndex === 0 ? page : editor;
    await expect(conflicted.getByRole('alert').filter({ hasText: '別の編集者が下書きを変更しました。' })).toBeVisible();
    await expect(question(conflicted, 1)).toHaveValue(candidates[conflictIndex]);
    await conflicted.getByRole('button', { name: '最新の下書きを確認', exact: true }).click();
    const reapply = conflicted.getByRole('button', { name: '確認した版に自分の設問を上書き保存', exact: true });
    await expect(reapply).toBeVisible();
    const resolved = responseFor(conflicted, 'PATCH', patchPath);
    await reapply.click();
    expect((await resolved).status()).toBe(200);
    const resolution = await read<Draft>(await page.request.get(draftPath), 200);
    expect(resolution.questions.map(({ field }) => field.label)).toEqual([candidates[conflictIndex], expected[1]]);

    checkpoint('collaboration-publication');
    const denied = await csrfAwareRequest(editor.request, 'POST', versionsPath, {
      data: { action: 'publish', expectedVersionNo: 1, expectedDraftRevision: resolution.revision },
    });
    expect([403, 404]).toContain(denied.status());
    await expect(question(page, 1)).toHaveValue(candidates[conflictIndex], { timeout: 25_000 });
    await expect(question(editor, 2)).toHaveValue(expected[1]);
    await page.getByRole('button', { name: '初回公開を確認', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存した設問を公開', exact: true })).toBeVisible();
    const laterSave = responseFor(editor, 'PATCH', patchPath);
    await question(editor, 2).fill('New revision during publication review');
    expect((await laterSave).status()).toBe(200);

    const stalePublication = await csrfAwareRequest(page.request, 'POST', versionsPath, {
      data: { action: 'publish', expectedVersionNo: 1, expectedDraftRevision: resolution.revision },
    });
    expect(stalePublication.status()).toBe(409);
    await expect(question(page, 2)).toHaveValue('New revision during publication review', { timeout: 25_000 });
    await expect(page.getByRole('button', { name: '保存した設問を公開', exact: true })).toHaveCount(0);

    checkpoint('collaboration-reconnect');
    const publisherContext = page.context();
    const presenceStatus = page.locator('app-aq-workspace-draft-presence').getByRole('status');
    await publisherContext.setOffline(true);
    try {
      await expect(page.getByTestId('realtime-connection-state')).toHaveText('Offline. Core requests may be unavailable.');
      await expect(presenceStatus).toHaveText('共同編集者の状況を表示できません。');
      await expect(ownerPresence).toHaveCount(0);
      const missedSave = responseFor(editor, 'PATCH', patchPath);
      await question(editor, 2).fill('Remote edit while publisher was offline');
      expect((await missedSave).status()).toBe(200);
    } finally {
      await publisherContext.setOffline(false);
    }
    await expect(question(page, 2)).toHaveValue('Remote edit while publisher was offline', { timeout: 25_000 });
    await expect(ownerPresence.getByRole('listitem')).toContainText('Synthetic Workspace Editor', { timeout: 25_000 });
    await expect(presenceStatus).toHaveText('');
    await expect(page.getByRole('button', { name: '保存した設問を公開', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '初回公開を確認', exact: true }).click();
    const published = responseFor(page, 'POST', versionsPath);
    await page.getByRole('button', { name: '保存した設問を公開', exact: true }).click();
    expect((await published).status()).toBe(201);

    checkpoint('collaboration-revocation');
    await page.goto('/app/account', { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: '権限の付与', exact: true }).click();
    const grantRow = page.getByRole('listitem').filter({ hasText: workspace.name })
      .filter({ hasText: 'Synthetic Workspace Editor' }).filter({ hasText: 'survey.questions.edit' });
    await grantRow.getByRole('button', { name: '権限を取り消す' }).click();
    const revoked = responseFor(page, 'POST', grantPath + '/' + access.id + '/revoke');
    // Revocation invalidation is delivered by the outbox, after the mutation response.
    const protectedFormPath = '/api/v1/core/workspaces/' + workspace.id + '/survey-forms/' + id;
    const deniedAfterRevocation = editor.waitForResponse(response => response.request().method() === 'GET' &&
      new URL(response.url()).pathname === protectedFormPath && response.status() === 404, { timeout: 25_000 });
    await page.getByRole('button', { name: '取り消しを確定' }).click();
    expect((await revoked).status()).toBe(200);
    expect((await deniedAfterRevocation).status()).toBe(404);
    await expect(question(editor, 1)).toHaveCount(0);
    await expect.poll(async () => (await editor.request.get(draftPath)).status()).toBe(404);
  } finally {
    await editor.close();
  }
});
