import 'server-only';
import { cookies } from 'next/headers';
import type { Locale } from '@careguide/shared';
import { LOCALE_COOKIE, dictionaries } from './dictionaries';

export async function getLocale(): Promise<Locale> {
  const value = (await cookies()).get(LOCALE_COOKIE)?.value;
  // English unless the user has chosen Vietnamese in this browser.
  return value === 'vi' ? 'vi' : 'en';
}

export async function getDictionary() {
  const locale = await getLocale();
  return { locale, t: dictionaries[locale] };
}
