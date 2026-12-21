import { defineConfig, type BrowserName } from '@playwright/test';

const snapshotDir = process.env.COGLATAS_FORMS_VISUAL_SNAPSHOTS;
if (!snapshotDir) {
  throw new Error('Set COGLATAS_FORMS_VISUAL_SNAPSHOTS to the local baseline directory.');
}

export default defineConfig({
  testMatch: 'forms-editor.spec.ts',
  snapshotDir,
  snapshotPathTemplate: '{snapshotDir}/{arg}{ext}',
  workers: 1,
  retries: 0,
  use: {
    baseURL: 'http://127.0.0.1:4178',
    browserName: (process.env.COGLATAS_FORMS_ACCESSIBILITY_BROWSER ?? 'chromium') as BrowserName,
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
  },
});
