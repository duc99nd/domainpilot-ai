import { expect, test } from '@playwright/test';
import { ask, openAssistant } from './helpers';

test.describe('store support', () => {
  test('finds, compares and checks products over three turns @mobile', async ({ page }) => {
    await openAssistant(page, { domain: 'store' });
    await ask(page, 'Show me wireless headphones under 2,000,000 VND.');
    await expect(page.getByTestId('product-card')).toHaveCount(3);
    await ask(page, 'Compare the first two.');
    const comparison = page.getByTestId('product-comparison-card');
    await expect(comparison).toContainText('Loop On-Ear');
    await expect(comparison).toContainText('Drift');
    await ask(page, 'Which one is in stock?');
    await expect(page.getByTestId('stock-card')).toContainText('Out of stock');
    await expect(page.getByTestId('assistant-text').last()).toContainText('Drift: in stock (12)');
    await expect(page.getByTestId('chat-input')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  });

  test('returns an order only after confirmation, visible after a refresh @mobile', async ({
    page,
  }) => {
    await openAssistant(page, { domain: 'store' });
    await ask(page, 'I want to return an order');
    const order = page
      .getByTestId('order-card')
      .filter({ hasText: 'Relay Headset' })
      .getByTestId('return-button');
    await order.click();
    const card = page.getByTestId('return-card');
    await expect(card).toContainText('30-day return window');
    await expect(card.getByRole('link', { name: 'Return policy' })).toHaveAttribute(
      'href',
      /\/sources\?domain=store&doc=doc_/,
    );
    await expect(card.getByTestId('confirm-return')).toBeDisabled();
    await card.getByTestId('unopened').check();
    await card.getByTestId('confirm-return').dblclick();
    const reference = await page
      .getByTestId('return-result')
      .getByTestId('reference-code')
      .innerText();
    expect(reference).toMatch(/^RT-/);

    await page.reload();
    await expect(page.getByTestId('return-result')).toContainText(reference);
    await expect(page.getByTestId('return-card')).toContainText('can no longer be confirmed');
    await page.goto('/store/orders');
    await expect(page.getByTestId('return-reference')).toHaveCount(1);
    await expect(page.getByTestId('return-reference')).toContainText(reference);
  });

  test('a dismissed return is not created', async ({ page }) => {
    await page.goto('/store/orders');
    await page.getByTestId('return-button').first().click();
    await page.getByTestId('dismiss-return').click();
    await expect(page.getByTestId('return-card')).toContainText('No return request was created');
    await page.reload();
    await expect(page.getByTestId('return-button').first()).toBeVisible();
    await expect(page.getByTestId('return-reference')).toHaveCount(0);
  });

  test('works in Vietnamese, including the follow-ups', async ({ page }) => {
    await openAssistant(page, { domain: 'store', locale: 'vi' });
    await ask(page, 'Tìm tai nghe không dây dưới 2 triệu');
    await ask(page, 'So sánh hai cái đầu tiên');
    await expect(page.getByTestId('product-comparison-card')).toContainText('Thời lượng pin');
    await ask(page, 'Cái nào còn hàng?');
    await expect(page.getByTestId('assistant-text').last()).toContainText('Drift: còn hàng (12)');
    await ask(page, 'Đơn hàng của tôi đang ở đâu?');
    await page.getByTestId('track-button').first().click();
    await expect(page.getByTestId('assistant-text').last()).toContainText('đang trên đường giao');
  });

  test('the catalogue page filters by category', async ({ page }) => {
    await page.goto('/store/products');
    await expect(page.getByTestId('chat-domain')).toHaveCount(0);
    await expect(page.getByTestId('demo-notice')).toContainText('Cobalt Lane');
    await page.getByRole('link', { name: 'Earbuds' }).click();
    await expect(page.getByTestId('product-card')).toHaveCount(2);
    await expect(page.getByTestId('product-list')).toContainText('No stock record');
  });
});
