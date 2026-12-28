import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'desktop-layout.real.spec.ts',
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 90_000,
  use: {
    browserName: 'chromium',
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
