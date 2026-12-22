import { test } from '@playwright/test';
import { ask, openAssistant } from './helpers';

// Run with: pnpm screenshots  (writes docs/screenshots/*.png from the live app)
test.describe('@screenshots', () => {
  test.use({ viewport: { width: 1280, height: 860 } });

  test('capture README screenshots', async ({ page }) => {
    await page.goto('/');
    await page.screenshot({ path: 'docs/screenshots/landing.png' });

    await openAssistant(page);
    await ask(page, 'Find a dermatologist in Cau Giay');
    await page.getByTestId('provider-card').first().getByTestId('slot-chip').first().click();
    const card = page.getByTestId('confirmation-card');
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    await page.screenshot({ path: 'docs/screenshots/assistant-booking.png' });

    await openAssistant(page);
    await ask(page, 'Is there parking at Moc Lan clinic?');
    await page.screenshot({ path: 'docs/screenshots/assistant-citations.png' });

    await openAssistant(page, { domain: 'store' });
    await ask(page, 'Show me wireless headphones under 2,000,000 VND');
    await ask(page, 'Compare the first two');
    await page.screenshot({ path: 'docs/screenshots/assistant-store.png' });

    await page.goto('/providers?specialty=pediatrics');
    await page.screenshot({ path: 'docs/screenshots/directory.png' });

    await page.goto('/evaluations');
    await page.screenshot({ path: 'docs/screenshots/evaluations.png', fullPage: true });
  });
});
