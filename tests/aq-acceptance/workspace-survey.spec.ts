import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type APIResponse, type Page, type Response } from '@playwright/test';

import { csrfAwareRequest } from '../functional/helpers/csrf';

const forms = '/api/v1/core/forms';

function responseFor(page: Page, method: string, path: string): Promise<Response> {
  return page.waitForResponse(response => response.request().method() === method && new URL(response.url()).pathname === path);
}

async function read<T>(response: Response | APIResponse, status: number): Promise<T> {
  expect(response.status()).toBe(status);
  return (await response.json() as { data: T }).data;
}

test('publishes and runs a Workspace Survey through the public response and CSV lifecycle', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = (description: string) => testInfo.annotations.push({ type: 'aq-journey-checkpoint', description });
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

  checkpoint('create-workspace');
  const workspaceName = 'Synthetic Workspace Survey ' + randomUUID();
  await page.getByTestId('create-workspace-action').click();
  await page.getByTestId('workspace-create-name').fill(workspaceName);
  const workspaceCreate = responseFor(page, 'POST', '/api/workspaces');
  await page.getByRole('dialog').locator('button[type=submit]').click();
  const workspace = await read<{ id: string; name: string }>(await workspaceCreate, 201);
  expect(workspace.name).toBe(workspaceName);
  await page.getByTestId('workspace-switcher').selectOption(workspace.id);

  checkpoint('grant-operator');
  // Provision the synthetic owner's Workspace capabilities before using the Forms UI.
  for (const capabilityKey of ['survey.questions.edit', 'survey.manage', 'feedback.read.managed', 'feedback.export.aggregate']) {
    const granting = await csrfAwareRequest(page.request, 'POST', '/api/tenant/capability-grants', {
      data: { subjectUserId: userId, capabilityKey, scopeType: 1, scopeId: workspace.id, expiresAt: null },
    });
    expect(await read(granting, 200)).toMatchObject({ capabilityKey, scopeId: workspace.id });
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  checkpoint('open-forms');
  await page.getByTestId('mobile-nav-toggle').click();
  await page.getByTestId('mobile-navigation').locator('a[href="/app/aq/forms"]').click();
  await page.getByTestId('aq-forms-workspace').selectOption(workspace.id);

  checkpoint('create-survey');
  const draftTitle = 'Synthetic Workshop ' + randomUUID();
  const title = draftTitle + ' revised';
  const instructions = 'Select one activity.';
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
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await page.getByRole('button', { name: `下書きの詳細を編集 · ${draftTitle}` }).click();
  const metadata = page.locator('form').filter({ has: page.getByRole('button', { name: '下書きの詳細を保存' }) });
  await metadata.getByRole('textbox', { name: 'アンケート名', exact: true }).fill(title);
  await metadata.getByRole('textbox', { name: '説明（任意）', exact: true }).fill(instructions);
  const editingForm = responseFor(page, 'PATCH', formPath + '/metadata');
  await metadata.getByRole('button', { name: '下書きの詳細を保存' }).click();
  expect(await read(await editingForm, 200)).toMatchObject({ id: form.id, title, description: instructions });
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
    await expect(guest.getByText(instructions, { exact: true })).toBeVisible();
    await expect(guest.getByRole('button', { name: '送信', exact: true })).toHaveCSS('background-color', 'rgb(20, 60, 117)');
    await guest.getByRole('radio', { name: 'Robotics', exact: true }).check();
    const submissionPath = '/api/v1/public/surveys/' + url.pathname.split('/').at(-1) + '/submissions';
    const submitting = responseFor(guest, 'POST', submissionPath);
    await guest.getByRole('button', { name: '送信', exact: true }).click();
    expect(await read(await submitting, 201)).toMatchObject({ accepted: true });

    checkpoint('view-results');
    await page.getByRole('button', { name: '回答', exact: true }).click();
    await expect(page).toHaveURL(editorUrl + '?view=responses');
    const responses = page.getByRole('region', { name: '回答', exact: true });
    await expect(responses.getByRole('status').filter({ hasText: /^全 1 件中 1 件の回答$/u })).toBeVisible();
    await responses.getByRole('button', { name: '回答を見る', exact: true }).click();
    await expect(responses.getByRole('region', { name: '回答の詳細' })).toContainText('Robotics');

    await page.getByRole('button', { name: '集計', exact: true }).click();
    await expect(page).toHaveURL(editorUrl + '?view=analytics');
    const analytics = page.getByRole('region', { name: '集計', exact: true });
    await expect(analytics.getByText('1 件の回答', { exact: true })).toBeVisible();
    await expect(analytics.getByRole('region', { name: '日別の回答数（UTC）' })).toContainText('1');
    checkpoint('generate-export');
    const exportPath = formPath + '/workspace-publication/exports';
    const preparing = responseFor(page, 'POST', exportPath);
    await analytics.getByRole('button', { name: 'CSVを準備', exact: true }).click();
    const { exportRequestId } = await read<{ exportRequestId: string }>(await preparing, 202);
    const running = responseFor(page, 'POST', exportPath + '/' + exportRequestId + '/retry');
    await analytics.getByRole('button', { name: 'CSVを生成・再試行' }).click();
    expect(await read(await running, 200)).toMatchObject({ state: 'ready' });
    const downloading = page.waitForEvent('download');
    await analytics.getByRole('button', { name: 'CSVをダウンロード', exact: true }).click();
    const csv = await downloading;
    expect(csv.suggestedFilename()).toBe('workspace-survey.csv');
    expect(await csv.failure()).toBeNull();
    const contents = await readFile(await csv.path(), 'utf8');
    expect(contents).toContain('Choose an activity');
    expect(contents).toContain('Robotics');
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
  } finally {
    await Promise.all([guest.close(), lateGuest.close()]);
  }
});
