import { defineConfig, devices } from '@playwright/test';

/**
 * E2E tests run against the real stack in mock mode (no API keys):
 * NestJS API on :4000 and Next.js on :3000, both on a seeded database.
 * Locally, running dev servers are reused. Set PW_CHANNEL=chrome to use an
 * installed Google Chrome instead of downloading Playwright's Chromium.
 */
const channel = process.env['PW_CHANNEL'];
const browser = channel ? { channel } : {};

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
    baseURL: 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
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
      url: 'http://127.0.0.1:4000/api/health',
      reuseExistingServer: !process.env['CI'],
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @careguide/web start',
      url: 'http://127.0.0.1:3000',
      reuseExistingServer: !process.env['CI'],
      timeout: 120_000,
    },
  ],
});
