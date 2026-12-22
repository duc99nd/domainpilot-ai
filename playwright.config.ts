import { defineConfig, devices } from '@playwright/test';

/**
 * E2E tests run against the real stack in mock mode (no API keys), on ports and a
 * database of their own. Start them with `pnpm test:e2e`, which prepares both; see
 * scripts/e2e.mjs. Set PW_CHANNEL=chrome to use an installed Google Chrome instead of
 * downloading Playwright's Chromium.
 */
const channel = process.env['PW_CHANNEL'];
const browser = channel ? { channel } : {};
const api = `http://127.0.0.1:${process.env['E2E_API_PORT'] ?? 4100}`;
const webPort = process.env['E2E_WEB_PORT'] ?? '3100';
const web = `http://127.0.0.1:${webPort}`;

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['github'], ['html', { open: 'never' }]] : 'list',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: web,
    trace: 'retain-on-failure',
    // A Vietnamese browser still starts in English: only the user's choice changes that.
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
  },
  grepInvert: process.env['SCREENSHOTS'] ? undefined : /@screenshots/,
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], ...browser } },
    { name: 'mobile', use: { ...devices['Pixel 7'], ...browser }, grep: /@mobile/ },
  ],
  webServer: [
    {
      command: 'pnpm --filter @careguide/api start',
      // Never call a paid model from tests, whatever .env says.
      env: { LLM_PROVIDER: 'mock' },
      url: `${api}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @careguide/web start',
      env: { PORT: webPort },
      url: web,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
