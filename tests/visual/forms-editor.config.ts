import { defineConfig } from '@playwright/test';

const snapshotDir = process.env.COGLATAS_FORMS_VISUAL_SNAPSHOTS;
if (!snapshotDir) {
  throw new Error('Set COGLATAS_FORMS_VISUAL_SNAPSHOTS to the local baseline directory.');
}

const browserName = process.env.COGLATAS_FORMS_ACCESSIBILITY_BROWSER ?? 'chromium';
if (browserName !== 'chromium' && browserName !== 'firefox' && browserName !== 'webkit') {
  throw new Error('Expected chromium, firefox, or webkit.');
}

export default defineConfig({
  testMatch: 'forms-editor.spec.ts',
  snapshotDir,
  snapshotPathTemplate: '{snapshotDir}/{arg}{ext}',
  workers: 1,
  retries: 0,
  use: {
    baseURL: 'http://127.0.0.1:4178',
    browserName,
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
  },
});
