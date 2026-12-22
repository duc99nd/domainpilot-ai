import { expect, type Page } from '@playwright/test';
import type { DomainId, Locale } from '@careguide/shared';

export async function ask(page: Page, text: string) {
  const input = page.getByTestId('chat-input');
  await input.fill(text);
  await input.press('Enter');
  // Wait for the turn to finish: the composer shows Send again.
  await expect(page.getByTestId('stop-button')).toHaveCount(0, { timeout: 20_000 });
}

/** Choose the interface language the way a user does. New sessions start in English. */
export async function chooseLanguage(page: Page, locale: Locale) {
  await page.getByTestId(`locale-${locale}`).first().click();
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
}

export async function openAssistant(
  page: Page,
  { domain = 'healthcare', locale = 'en' }: { domain?: DomainId; locale?: Locale } = {},
) {
  await page.goto(`/assistant?domain=${domain}`);
  await expect(page.getByTestId('chat-empty')).toBeVisible();
  if (locale === 'vi') await chooseLanguage(page, 'vi');
}
