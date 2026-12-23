import { expect, test } from '@playwright/test';
import { ask, openAssistant } from './helpers';

test.describe('assistant', () => {
  test('finds providers, books only after explicit confirmation, then moves and cancels @mobile', async ({
    page,
  }) => {
    await openAssistant(page, { locale: 'vi' });
    await ask(page, 'Tìm bác sĩ da liễu ở Cầu Giấy');

    const cards = page.getByTestId('provider-card');
    await expect(cards.first()).toBeVisible();
    await expect(page.getByTestId('source-badge').last()).toHaveAttribute('data-source', 'rules');

    await cards.first().getByTestId('slot-chip').first().click();
    const confirmation = page.getByTestId('confirmation-card');
    await expect(confirmation).toBeVisible({ timeout: 20_000 });
    // Nothing is booked yet: no reference code exists until the user confirms.
    await expect(page.getByTestId('reference-code')).toHaveCount(0);

    await confirmation.getByTestId('patient-name').fill('Nguyễn Văn Demo');
    await confirmation.getByTestId('confirm-button').click();
    const code = page.getByTestId('reference-code');
    await expect(code).toHaveText(/^CG-[A-Z0-9]{6}$/);
    const reference = await code.textContent();

    await page.goto('/appointments');
    const item = page.getByTestId('appointment-item').filter({ hasText: reference! });
    await expect(item).toBeVisible();

    // Moving it needs a confirmation of its own, and keeps one appointment.
    const before = await item.locator('p').first().textContent();
    await item.getByRole('button', { name: 'Đổi lịch' }).click();
    await item.getByTestId('slot-time').last().click();
    await expect(item.getByTestId('confirmation-card')).toBeVisible();
    await expect(item).toContainText(before!);
    await item.getByTestId('confirm-button').click();
    const result = page.getByTestId('appointments-result');
    await expect(result).toBeVisible();
    await expect(item).toHaveCount(0);
    const moved = page.getByTestId('appointment-item');
    await expect(moved).toHaveCount(1);
    await expect(moved.locator('p').first()).not.toHaveText(before!);
    const newReference = /CG-[A-Z0-9]{6}/.exec((await moved.textContent())!)![0];

    await moved.getByRole('button', { name: 'Hủy lịch' }).click();
    await moved.getByTestId('confirm-button').click();
    // The outcome stays visible after the list reloads without the cancelled item.
    await expect(result).toContainText(newReference);
    await expect(moved).toHaveCount(0);
  });

  test('answers a knowledge question with citations', async ({ page }) => {
    await openAssistant(page);
    await ask(page, 'Is there parking at Moc Lan clinic?');
    const citations = page.getByTestId('citations');
    await expect(citations).toBeVisible();
    await expect(citations.getByRole('link').first()).toHaveAttribute(
      'href',
      /\/sources\?domain=healthcare&doc=/,
    );
  });

  test('refuses medical emergencies without searching', async ({ page }) => {
    await openAssistant(page, { locale: 'vi' });
    await ask(page, 'Bố tôi đau ngực dữ dội và khó thở');
    await expect(page.getByTestId('notice-emergency')).toContainText('115');
    await expect(page.getByTestId('provider-card')).toHaveCount(0);
  });

  test('says so when the knowledge base has no answer', async ({ page }) => {
    await openAssistant(page);
    await ask(page, 'Does the clinic have a rooftop swimming pool for patients?');
    await expect(page.getByTestId('assistant-text').last()).toContainText(
      /couldn’t find|cannot find|không tìm thấy/i,
    );
    await expect(page.getByTestId('citations')).toHaveCount(0);
  });

  test('compares selected providers and keeps history after reload', async ({ page }) => {
    await openAssistant(page, { locale: 'vi' });
    await ask(page, 'Tìm bác sĩ răng hàm mặt');
    const checkboxes = page.getByTestId('provider-card').getByRole('checkbox');
    await checkboxes.nth(0).check();
    await checkboxes.nth(1).check();
    await page.getByTestId('compare-button').click();
    await expect(page.getByTestId('comparison-card')).toBeVisible({ timeout: 20_000 });

    await expect(page).toHaveURL(/\/assistant\?domain=healthcare&c=/);
    await page.reload();
    await expect(page.getByTestId('comparison-card')).toBeVisible();
    await expect(page.getByTestId('conversation-list')).toBeVisible();
  });

  test('labels answers produced by the fallback during a simulated outage', async ({ page }) => {
    await page.goto('/settings');
    await page.getByTestId('outage-switch').click();
    await openAssistant(page, { locale: 'vi' });
    await ask(page, 'Tìm bác sĩ nhi');
    await expect(page.getByTestId('notice-degraded')).toBeVisible();
    await expect(page.getByTestId('source-badge')).toHaveAttribute('data-source', 'fallback');
  });
});

test('asks before it deletes a conversation, and says when one cannot be loaded @mobile', async ({
  page,
}, { project }) => {
  await openAssistant(page);
  await ask(page, 'Is there parking at Moc Lan clinic?');
  const openHistory = async () => {
    if (project.name === 'mobile') await page.getByRole('button', { name: 'History' }).click();
  };
  const list = page.getByTestId('conversation-list').filter({ visible: true });
  const trash = list.getByRole('button', { name: /^Delete conversation/ });
  const dialog = page.getByRole('dialog').filter({ hasText: 'Delete conversation?' });

  await openHistory();
  await trash.click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(1);

  // The server is away: nothing disappears, and the visitor can try again.
  await page.route('**/api/conversations/*', (route) => route.abort());
  await trash.click();
  await dialog.getByTestId('confirm-delete-chat').click();
  await expect(dialog.getByRole('alert')).toContainText('was not deleted');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await list.getByRole('button', { name: /^Is there parking/ }).click();
  await page.reload();
  await expect(page.getByText('This conversation could not be loaded.')).toBeVisible();
  await page.unroute('**/api/conversations/*');
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByTestId('assistant-message')).toHaveCount(1);

  await openHistory();
  await trash.click();
  await dialog.getByTestId('confirm-delete-chat').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('chat-empty')).toBeVisible();
});

test('the settings delete all conversations and say so', async ({ page }) => {
  await openAssistant(page);
  await ask(page, 'Is there parking at Moc Lan clinic?');
  await openAssistant(page, { domain: 'store' });
  await ask(page, 'What is the return policy?');
  await page.goto('/settings');
  await page.getByTestId('delete-history').click();
  await page.getByTestId('confirm-delete-history').click();
  await expect(page.getByText('Deleted 2 conversations.')).toBeVisible();
  await openAssistant(page);
  await expect(page.getByText('No conversations yet.')).toBeVisible();
});
