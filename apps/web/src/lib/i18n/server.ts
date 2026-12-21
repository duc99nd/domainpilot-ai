import 'server-only';
import { cookies } from 'next/headers';
import type { Locale } from '@careguide/shared';
import { LOCALE_COOKIE, dictionaries } from './dictionaries';

export async function getLocale(): Promise<Locale> {
  const value = (await cookies()).get(LOCALE_COOKIE)?.value;
  return value === 'en' ? 'en' : 'vi';
}

export async function getDictionary() {
  const locale = await getLocale();
  return { locale, t: dictionaries[locale] };
}
