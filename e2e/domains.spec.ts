import { expect, test } from '@playwright/test';
import { ask, chooseLanguage, openAssistant } from './helpers';

test.describe('domains', () => {
  test('store answers cite a policy that opens from the source list @mobile', async ({ page }) => {
    await openAssistant(page, { domain: 'store' });
    await ask(page, 'Can I return an unopened headset?');
    const reply = page.getByTestId('assistant-message').last();
    await expect(reply.getByTestId('assistant-text')).toContainText('30 days');

    // Inline references and the source list name the same passages.
    const markers = await reply.getByTestId('citation-marker').allTextContents();
    const sources = await reply.getByTestId('citations').locator('li > span').allTextContents();
    expect([...new Set(markers)].sort()).toEqual([...sources].sort());

    await reply.getByTestId('citations').getByRole('link').first().click();
    const dialog = page.getByTestId('document-dialog');
    await expect(dialog).toContainText('Return policy');
    await expect(dialog).toContainText('within 30 days of delivery');
  });

  test('says when the store policies do not cover a follow-up', async ({ page }) => {
    await openAssistant(page, { domain: 'store' });
    await ask(page, 'Can I return an unopened headset?');
    await ask(page, 'Do you offer gift wrapping?');
    const reply = page.getByTestId('assistant-message').last();
    await expect(reply).toContainText('couldn’t find');
    await expect(reply.getByTestId('citations')).toHaveCount(0);
  });

  test('switching domains opens a clean chat; each history stays in its domain @mobile', async ({
    page,
  }) => {
    await openAssistant(page);
    await ask(page, 'Is there parking at Moc Lan clinic?');
    const healthcareUrl = page.url();

    await page.getByTestId('domain-store').filter({ visible: true }).click();
    await expect(page.getByTestId('chat-empty')).toBeVisible();
    await expect(page.getByTestId('chat-domain')).toHaveText('Store support');
    await expect(page.getByTestId('assistant-message')).toHaveCount(0);
    await expect(page.getByTestId('demo-notice')).toContainText('Cobalt Lane');
    await ask(page, 'How much is shipping?');
    await expect(page.getByTestId('assistant-text')).toContainText('30,000 VND');
    const storeId = new URL(page.url()).searchParams.get('c');

    const list = async (domain: string) => {
      const response = await page.request.get(`/api/conversations?domain=${domain}`);
      return (await response.json()) as Array<{ id: string; title: string }>;
    };
    expect((await list('healthcare')).map((c) => c.title)).toEqual([
      'Is there parking at Moc Lan clinic?',
    ]);
    expect((await list('store')).map((c) => c.id)).toEqual([storeId]);

    await page.getByTestId('domain-healthcare').filter({ visible: true }).click();
    await expect(page.getByTestId('chat-empty')).toBeVisible();
    await page.goto(healthcareUrl);
    await expect(page.getByTestId('user-message')).toHaveText(/parking at Moc Lan/);
    await expect(page.getByTestId('chat-domain')).toHaveText('Healthcare');

    // A link from before domains existed opens in the domain stored with the conversation.
    await page.goto(`/assistant?c=${storeId}`);
    await expect(page.getByTestId('chat-domain')).toHaveText('Store support');
    await expect(page.getByTestId('user-message')).toHaveText(/How much is shipping/);
  });

  test('long replies scroll the message list only @mobile', async ({ page }) => {
    await openAssistant(page);
    await ask(page, 'Find a dermatologist in Cau Giay');
    await ask(page, 'Is there parking at Moc Lan clinic?');
    await expect(page.getByTestId('demo-notice')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('chat-input')).toBeInViewport({ ratio: 1 });
    const size = await page.evaluate(() => ({
      scrolled: window.scrollY,
      extraHeight: document.documentElement.scrollHeight - window.innerHeight,
      extraWidth: document.documentElement.scrollWidth - window.innerWidth,
    }));
    expect(size).toEqual({ scrolled: 0, extraHeight: 0, extraWidth: 0 });

    // A reader who has scrolled up stays there while the next reply arrives.
    const list = page.getByTestId('message-list');
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/chat', async (route) => {
      await held;
      await route.continue();
    });
    await page.getByTestId('chat-input').fill('Show my appointments');
    await page.getByTestId('chat-input').press('Enter');
    await expect(page.getByTestId('user-message')).toHaveCount(3);
    await list.evaluate((el) => el.scrollTo({ top: 0 }));
    release();
    await expect(page.getByTestId('assistant-message')).toHaveCount(3);
    await expect(page.getByTestId('stop-button')).toHaveCount(0);
    expect(await list.evaluate((el) => el.scrollTop)).toBe(0);
  });

  test('a late reply never appears in the other domain', async ({ page }) => {
    // Hold the healthcare reply back until the store chat is open.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/chat', async (route) => {
      const body = route.request().postDataJSON() as { domain: string };
      if (body.domain === 'healthcare') await held;
      await route.continue().catch(() => undefined);
    });
    await openAssistant(page);
    await page.getByTestId('chat-input').fill('Find a dermatologist in Cau Giay');
    await page.getByTestId('chat-input').press('Enter');
    await expect(page.getByTestId('chat-status')).toBeVisible();

    await page.getByTestId('domain-store').filter({ visible: true }).click();
    await expect(page.getByTestId('chat-empty')).toBeVisible();
    release();
    await ask(page, 'How long is the warranty on headphones?');
    await expect(page.getByTestId('assistant-text')).toContainText('12-month');
    await expect(page.getByTestId('assistant-message')).toHaveCount(1);
    await expect(page.getByTestId('provider-card')).toHaveCount(0);
  });

  test('keeps the wording of old messages when the language changes', async ({ page }) => {
    await openAssistant(page, { domain: 'store', locale: 'vi' });
    await ask(page, 'Tai nghe chưa mở hộp có trả lại được không?');
    await expect(page.getByTestId('assistant-text')).toContainText('30 ngày');
    await chooseLanguage(page, 'en');
    await expect(page.getByTestId('assistant-text')).toContainText('30 ngày');
    await ask(page, 'How much is shipping?');
    await expect(page.getByTestId('assistant-text').last()).toContainText('30,000 VND');
  });
});
