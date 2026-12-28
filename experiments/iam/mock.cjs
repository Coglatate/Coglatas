const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    console.log(browser.version());
    const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 700 } });
    await page.goto(pathToFileURL(__dirname + '/mock.html').href);
    async function apply(expected) {
      await page.getByLabel('Confirm simulation').check();
      await page.getByText('Apply scenario').focus();
      await page.keyboard.press('Enter');
      assert.match(await page.locator('output').textContent(), expected);
    }
    await apply(/^Deny/);
    await page.selectOption('[name=grant]', 'Active');
    await apply(/^Allow.*Direct/);
    await page.selectOption('[name=role]', 'Admin');
    await page.selectOption('[name=grant]', 'Revoked');
    await apply(/^Allow.*Inherited.*Revoked/);
    await page.check('[name=suspended]');
    await apply(/^Deny/);
    await page.selectOption('[name=state]', 'Unavailable');
    await apply(/^Indeterminate/);
    assert.equal(await page.locator('li').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await page.selectOption('[name=state]', 'Stale');
    await apply(/^Indeterminate.*Stale/);
    await page.selectOption('[name=state]', 'Current');
    await page.uncheck('[name=suspended]');
    await page.check('[name=archived]');
    await apply(/^Read-only/);
    await page.selectOption('[name=subject]', 'River');
    await apply(/^Indeterminate.*unsupported/);
    await page.selectOption('[name=state]', 'Hidden');
    await apply(/^Hidden$/);
    await page.getByRole('link', { name: 'Principal' }).click();
    assert.match(page.url(), /#principal$/);
    assert.equal(await page.locator('select:not(label select)').count(), 0);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.getByText('Clear', { exact: true }).click();
    await apply(/^Deny/);
    console.log('Ten synthetic scenarios passed');
  } finally {
    await browser.close();
  }
})();
