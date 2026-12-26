import { expect, test, type Page } from '@playwright/test';
import { loginViaApi } from '../functional/helpers/auth';
import { csrfAwareRequest } from '../functional/helpers/csrf';

function fixtureSetting(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`Missing AQ durable export fixture setting ${key}.`);
  return value;
}

test.use({ extraHTTPHeaders: { 'X-Tenant-Slug': fixtureSetting('COGLATAS_AQ_SYNTHETIC_TENANT_SLUG') } });

async function prepare(page: Page): Promise<string> {
  const presentation = encodeURIComponent(fixtureSetting('COGLATAS_AQ_PRESENTATION_ID'));
  await page.addInitScript(() => localStorage.setItem('coglatas.locale', 'en'));
  await loginViaApi(page.request, {
    email: fixtureSetting('COGLATAS_AQ_SYNTHETIC_EMAIL'),
    password: fixtureSetting('COGLATAS_AQ_SYNTHETIC_PASSWORD'),
  });
  await page.goto(`/app/aq/feedback/${presentation}`);
  const created = page.waitForResponse(response =>
    new URL(response.url()).pathname === `/api/v1/core/presentations/${presentation}/feedback-export` &&
    response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Prepare summary export' }).click();
  const response = await created;
  expect(response.status()).toBe(202);
  const { data } = await response.json() as { data: { exportRequestId: string; execution: string } };
  expect(data.execution).toBe('durable');
  await expect(page.getByRole('status').filter({ hasText: 'Queued' })).toContainText('Attempts 0');
  return encodeURIComponent(data.exportRequestId);
}

test('requester confirms cancellation with the keyboard and status persists', async ({ page }) => {
  const request = await prepare(page);
  await page.getByRole('button', { name: 'Cancel export', exact: true }).press('Enter');
  await page.getByRole('group', { name: 'Cancel this export?' }).getByRole('button', { name: 'Confirm cancellation' }).press('Enter');
  const lifecycle = page.getByRole('status').filter({ hasText: 'Attempts 0' });
  await expect(lifecycle).toContainText('Cancelled');
  await expect(page.getByRole('button', { name: 'Check and save CSV' })).toHaveCount(0);
  const status = await page.request.get(`/api/v1/core/presentation-feedback-exports/${request}`);
  expect(status.status()).toBe(200);
  expect((await status.json()).data).toMatchObject({ state: 'cancelled', attemptCount: 0 });
});

test('requester sees the completed attempt and downloads all four protected formats', async ({ page }) => {
  const request = await prepare(page);
  // Only the disposable test host exposes one real session-bound worker attempt.
  const attempt = await csrfAwareRequest(page.request, 'POST', `/fixture/feedback-exports/${request}/attempt`, { data: {} });
  expect(attempt.status()).toBe(204);
  await expect(page.getByRole('status').filter({ hasText: 'Ready' })).toContainText('Attempts 1');
  for (const format of ['CSV', 'JSON', 'XLSX', 'PDF']) {
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: `Check and save ${format}` }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(`presentation-feedback.${format.toLowerCase()}`);
    expect(await file.failure()).toBeNull();
    await file.delete();
  }
});
