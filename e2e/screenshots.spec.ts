import { expect, test } from '@playwright/test';
import { ask, openAssistant } from './helpers';

// Run with: pnpm screenshots  (writes the still pictures of docs/ from the running app)
test.describe('@screenshots', () => {
  test.use({ viewport: { width: 1280, height: 860 } });

  test('capture the picture of the documentation', async ({ page }) => {
    await openAssistant(page);
    await ask(page, 'Is there parking at Moc Lan clinic?');
    await expect(page.getByTestId('citations')).toBeVisible();
    await page.screenshot({ path: 'docs/screenshots/assistant-citations.png' });
  });
});
