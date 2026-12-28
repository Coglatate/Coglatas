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
    console.log('Five synthetic scenarios passed');
  } finally {
    await browser.close();
  }
})();
