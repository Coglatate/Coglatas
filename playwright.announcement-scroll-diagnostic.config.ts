import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  use: { ...base.use, trace: 'off', screenshot: 'off', video: 'off' },
});
