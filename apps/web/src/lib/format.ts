import { formatLocalDate, formatVnd, type Locale } from '@careguide/shared';

export { formatLocalDate, formatVnd };

export function formatSlot(localDate: string, localTime: string, locale: Locale): string {
  return `${localTime} · ${formatLocalDate(localDate, locale)}`;
}

export function formatDateTime(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(new Date(iso));
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts.at(-2)?.[0] ?? '') + (parts.at(-1)?.[0] ?? '')).toUpperCase();
}
