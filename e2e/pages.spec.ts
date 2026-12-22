import { expect, test } from '@playwright/test';
import { chooseLanguage } from './helpers';

test('landing page offers both demos and shows the demo notice @mobile', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('demo-notice')).toContainText('fictional');
  await page.getByTestId('cta-store').click();
  await expect(page).toHaveURL(/\/assistant\?domain=store/);
  await expect(page.getByTestId('chat-domain')).toHaveText('Store support');
});

test('starts in English and keeps an explicit choice across pages and reloads', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('One assistant platform');
  await chooseLanguage(page, 'vi');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Một nền tảng trợ lý');
  await page.goto('/assistant?domain=store');
  await expect(page.getByTestId('chat-domain')).toHaveText('Hỗ trợ cửa hàng');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
  await chooseLanguage(page, 'en');
  await page.goto('/providers');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Doctor directory');
});

test('filters the directory and opens a provider with live availability', async ({ page }) => {
  await page.goto('/providers');
  await chooseLanguage(page, 'vi');
  await page.getByLabel(/Chuyên khoa|Specialty/).selectOption('cardiology');
  await expect(page).toHaveURL(/specialty=cardiology/);
  const first = page.getByTestId('provider-card').first();
  await expect(first).toContainText(/Tim mạch/);
  await first.getByRole('link').first().click();
  await expect(page.getByTestId('provider-details')).toBeVisible();
  await expect(page.getByTestId('booking-panel').getByTestId('slot-time').first()).toBeVisible();
});

test('unknown provider returns the not-found page', async ({ page }) => {
  const response = await page.goto('/providers/does-not-exist');
  expect(response?.status()).toBe(404);
});

test('knowledge sources page runs retrieval', async ({ page }) => {
  await page.goto('/sources');
  const panel = page.getByTestId('retrieval-panel');
  await panel.getByRole('textbox').first().fill('gửi xe ô tô Mộc Lan');
  await panel.getByRole('button', { name: /Tìm|Search/ }).click();
  await expect(panel).toContainText(/Mộc Lan|Moc Lan/);
  await expect(page.getByTestId('documents-table')).toBeVisible();
});

test('evaluation dashboard states that mock runs are not model performance', async ({ page }) => {
  await page.goto('/evaluations');
  await expect(page.getByTestId('eval-honesty')).toBeVisible();
});

test('a first visit gets one session, however many requests the page makes', async ({ page }) => {
  const cookies = new Set<string>();
  page.on('response', async (response) => {
    const cookie = (await response.headersArray()).find(
      (h) => h.name.toLowerCase() === 'set-cookie',
    );
    if (cookie?.value.startsWith('cg_session=')) cookies.add(cookie.value.split(';')[0]!);
  });
  await page.goto('/settings');
  await expect(page.getByTestId('ai-card-demo')).toBeVisible();
  await page.goto('/assistant');
  await expect(page.getByTestId('chat-empty')).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(cookies.size).toBe(1);
});

test('pages allow only their own scripts, and nothing breaks that rule', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  for (const path of [
    '/',
    '/assistant',
    '/providers',
    '/sources',
    '/settings',
    '/store/products',
  ]) {
    const response = await page.goto(path);
    const policy = response!.headers()['content-security-policy']!;
    expect(policy).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(response!.headers()['cache-control']).toContain('no-store');
    await page.waitForLoadState('networkidle');
  }
  expect(violations).toEqual([]);
});
