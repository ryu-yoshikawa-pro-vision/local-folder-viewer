import { defineConfig } from '@playwright/test';

const publicUrl = process.env.PAGES_URL;
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.js',
  fullyParallel: true,
  workers: process.env.CI ? 2 : undefined,
  retries: 0,
  timeout: 30000,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: publicUrl || 'http://127.0.0.1:4173', browserName: 'chromium', trace: 'retain-on-failure' },
  webServer: publicUrl
    ? undefined
    : {
        command: 'node scripts/serve.mjs --test',
        url: 'http://127.0.0.1:4173/local-folder-viewer/',
        reuseExistingServer: false,
      },
});
