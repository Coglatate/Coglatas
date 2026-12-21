import { expect, test } from '@playwright/test';

const viewports = [
  { width: 1280, height: 900 },
  { width: 360, height: 800 },
];

for (const theme of ['light', 'dark'] as const) {
  for (const viewport of viewports) {
    test(`Forms draft editor in ${theme} at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.route('**/*', route =>
        new URL(route.request().url()).origin === 'http://127.0.0.1:4178' ? route.continue() : route.abort());
      await page.goto('/iframe.html?id=features-forms-workspace-draft-editor--ready&viewMode=story');
      const editor = page.locator('app-aq-workspace-draft-editor');
      await expect(editor).toBeVisible();
      const label = editor.locator('app-aq-common-question-row input').first();
      await expect(label).toBeVisible();
      await expect(label).toHaveValue('Which workshop did you attend?');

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
