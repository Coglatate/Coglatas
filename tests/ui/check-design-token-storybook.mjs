import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve, sep } from 'node:path';
import { chromium, firefox, webkit } from '@playwright/test';

const root = fileURLToPath(new URL('../../frontend/storybook-static/', import.meta.url));
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  const path = resolve(root, `.${decodeURIComponent(pathname)}`);
  if (!path.startsWith(resolve(root) + sep)) {
    response.writeHead(404).end();
    return;
  }
  try {
    const content = await readFile(path);
    response.writeHead(200, { 'content-type': mime[extname(path)] ?? 'application/octet-stream' }).end(content);
  } catch {
    response.writeHead(404).end();
  }
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const scenarios = [
  { name: 'dark-compact', theme: 'dark', density: 'compact', language: 'en', width: 1366 },
  { name: 'dark-comfortable', theme: 'dark', density: 'comfortable', language: 'ja', width: 320 },
  { name: 'light-compact', theme: 'light', density: 'compact', language: 'ja', width: 1366 },
  { name: 'light-comfortable', theme: 'light', density: 'comfortable', language: 'en', width: 390 }
];

const results = [];
async function inspect(engine, scenario, extra = {}) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: scenario.width, height: 824 }, ...extra });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.route('**/*', (route) => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    await page.goto(`${base}/iframe.html?id=shared-design-tokens--${scenario.name}&viewMode=story`);
    const scope = page.getByTestId('design-token-scope');
    await scope.waitFor();
    const before = await page.evaluate(() => {
      const root = document.documentElement;
      const untouched = !root.hasAttribute('data-coglatas-theme') && !root.hasAttribute('data-coglatas-density');
      root.dataset.coglatasTheme = 'dark';
      root.dataset.coglatasDensity = 'compact';
      return { untouched, theme: root.dataset.coglatasTheme, density: root.dataset.coglatasDensity };
    });
    assert.ok(before.untouched, 'Storybook fixture must leave document preferences untouched');
    await scope.locator('input').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const state = await scope.evaluate((element) => {
      const button = element.querySelector('.coglatas-button--secondary');
      const buttonStyle = getComputedStyle(button);
      const root = document.documentElement;
      const sample = document.createElement('span');
      sample.style.color = 'var(--coglatas-color-focus)';
      element.appendChild(sample);
      const expectedFocusColor = getComputedStyle(sample).color;
      sample.remove();
      return {
        theme: element.dataset.coglatasTheme,
        colorScheme: getComputedStyle(element).colorScheme,
        language: element.lang,
        density: element.dataset.coglatasDensity,
        height: button.getBoundingClientRect().height,
        scopeHeight: buttonStyle.getPropertyValue('--coglatas-button-height').trim(),
        rootHeight: getComputedStyle(root).getPropertyValue('--coglatas-button-height').trim(),
        rootTheme: root.dataset.coglatasTheme,
        rootDensity: root.dataset.coglatasDensity,
        focused: document.activeElement === button,
        focusWidth: buttonStyle.outlineWidth,
        focusStyle: buttonStyle.outlineStyle,
        focusColor: buttonStyle.outlineColor,
        expectedFocusColor,
        duration: buttonStyle.transitionDuration,
        overflow: root.scrollWidth > root.clientWidth,
        disabled: element.querySelector('button[disabled]')?.disabled ?? false
      };
    });
    assert.equal(state.theme, scenario.theme);
    if (!extra.forcedColors) assert.equal(state.colorScheme, scenario.theme);
    assert.equal(state.language, scenario.language);
    assert.equal(state.density, scenario.density);
    assert.equal(state.rootTheme, before.theme);
    assert.equal(state.rootDensity, before.density);
    assert.equal(state.rootHeight, '36px');
    const expectedHeight = scenario.density === 'compact' ? 36 : 44;
    assert.equal(state.scopeHeight, `${expectedHeight}px`);
    assert.ok(state.height >= expectedHeight);
    assert.ok(state.focused && state.focusStyle !== 'none' && state.focusWidth === '3px');
    if (!extra.forcedColors) assert.equal(state.focusColor, state.expectedFocusColor);
    assert.equal(state.overflow, false);
    assert.equal(state.disabled, true);
    if (extra.reducedMotion === 'reduce') assert.equal(state.duration, '0s');
    assert.deepEqual(pageErrors, []);
    if (engine.name() === 'chromium' && !extra.forcedColors) {
      const axePath = fileURLToPath(new URL('../../frontend/node_modules/axe-core/axe.min.js', import.meta.url));
      await page.addScriptTag({ path: axePath });
      const violations = await page.evaluate(async () => (await window.axe.run('[data-testid="design-token-scope"]')).violations.map(({ id }) => id));
      assert.deepEqual(violations, []);
    }
    results.push({ engine: engine.name(), scenario, extra, state });
  } finally {
    await browser.close();
  }
}

try {
  for (const scenario of scenarios) await inspect(chromium, scenario);
  await inspect(chromium, scenarios[1], { forcedColors: 'active', reducedMotion: 'reduce' });
  for (const engine of [firefox, webkit]) {
    for (const scenario of [scenarios[0], scenarios[3]]) await inspect(engine, scenario);
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  server.close();
}
