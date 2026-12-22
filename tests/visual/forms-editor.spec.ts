import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

const viewports = [
  { width: 1280, height: 900 },
  { width: 360, height: 800 },
];

const editorSelector = 'app-aq-workspace-draft-editor';
const labelSelector = 'app-aq-common-question-row > label > input';
const staticDirectory = process.env.COGLATAS_FORMS_VISUAL_STATIC_DIR;
const staticRoot = staticDirectory ? resolve(staticDirectory) : null;

async function openDraftEditor(page: Page) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:4178') return route.abort();
    if (!staticRoot) return route.continue();
    const file = resolve(staticRoot, `.${decodeURIComponent(url.pathname)}`);
    if (!file.startsWith(staticRoot + sep)) return route.abort();
    const info = await stat(file).catch(() => null);
    return info?.isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
  });
  await page.goto('/iframe.html?id=features-forms-workspace-draft-editor--ready&viewMode=story');
  const editor = page.locator(editorSelector);
  await expect(editor).toBeVisible();
  const label = editor.locator(labelSelector).first();
  await expect(label).toBeVisible();
  await expect(label).toHaveValue('Which workshop did you attend?');
  return { editor, label };
}

for (const theme of ['light', 'dark'] as const) {
  for (const viewport of viewports) {
    test(`Forms draft editor in ${theme} at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      const { editor } = await openDraftEditor(page);

      await page.evaluate(({ theme, width }) => {
        const root = document.documentElement;
        root.dataset.coglatasTheme = theme;
        root.dataset.coglatasDensity = width <= 860 ? 'comfortable' : 'compact';
        root.style.colorScheme = theme;
        document.body.classList.toggle('e-dark-mode', theme === 'dark');
      }, { theme, width: viewport.width });
      await page.evaluate(() => document.fonts.ready);

      if (process.env.COGLATAS_FORMS_VISUAL_NEGATIVE === '1') {
        await editor.evaluate(element => {
          element.style.opacity = '0.3';
        });
      }

      await expect(page).toHaveScreenshot(`forms-editor-${theme}-${viewport.width}.png`, {
        animations: 'disabled',
        caret: 'hide',
        scale: 'css',
        maxDiffPixels: 0,
      });
    });
  }
}

test('Forms question label supports keyboard focus and detects a missing accessible label', async ({ page }) => {
  const { label } = await openDraftEditor(page);
  const scan = () => new AxeBuilder({ page }).include(editorSelector).withRules(['label']).analyze();

  await label.focus();
  await expect(label).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(label).not.toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(label).toBeFocused();
  const valid = await scan();
  expect(valid.violations).toEqual([]);
  expect(valid.passes.map(result => result.id)).toContain('label');

  await label.evaluate(input => {
    const labelElement = input.closest('label');
    if (!labelElement) throw new Error('Expected a wrapping label for the question input.');
    for (const child of labelElement.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) child.textContent = '';
    }
  });
  const broken = await scan();
  expect(broken.violations.map(result => result.id)).toEqual(['label']);
  expect(broken.violations[0].nodes).toHaveLength(1);
});

test('Forms translation disclosure supports keyboard navigation and language-specific names', async ({ page }) => {
  const { editor } = await openDraftEditor(page);
  const question = editor.locator('app-aq-draft-question-card').first();
  const disclosure = question.locator('summary').filter({ hasText: 'Optional translations' });
  const japanese = question.getByRole('textbox', { name: 'Question 1 (Japanese)', exact: true });
  const english = question.getByRole('textbox', { name: 'Question 1 (English)', exact: true });

  await expect(japanese).toBeHidden();
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(japanese).toBeFocused();
  await expect(japanese).toHaveAttribute('lang', 'ja');
  await page.keyboard.press('Tab');
  await expect(english).toBeFocused();
  await expect(english).toHaveAttribute('lang', 'en');

  await page.keyboard.press('Shift+Tab');
  await expect(japanese).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(disclosure).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(japanese).toBeHidden();
  await expect(english).toBeHidden();
  await expect(disclosure).toBeFocused();
});

test('Forms question inspector supports keyboard dismissal and restores focus to its question', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const { editor } = await openDraftEditor(page);
  const properties = editor.getByRole('button', { name: 'Properties for question 1', exact: true });
  const question = editor.getByRole('heading', { name: 'Question 1', exact: true });
  const inspector = editor.getByRole('complementary', { name: 'Properties', exact: true });
  const inspectorHeading = inspector.getByRole('heading', { name: 'Properties', exact: true });

  await properties.focus();
  await expect(properties).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(inspectorHeading).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(question).toBeFocused();
});
