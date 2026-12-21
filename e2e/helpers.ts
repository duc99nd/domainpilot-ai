import { expect, type Page } from '@playwright/test';

export async function ask(page: Page, text: string) {
  const input = page.getByTestId('chat-input');
  await input.fill(text);
  await input.press('Enter');
  // Wait for the turn to finish: the composer shows Send again.
  await expect(page.getByTestId('stop-button')).toHaveCount(0, { timeout: 20_000 });
}

export async function openAssistant(page: Page) {
  await page.goto('/assistant');
  await expect(page.getByTestId('chat-empty')).toBeVisible();
}
