/**
 * Time zone helpers for Asia/Ho_Chi_Minh.
 *
 * Vietnam has used UTC+07:00 without daylight saving time since 1975, so local
 * wall-clock times convert to UTC with a fixed offset. All instants are stored
 * as UTC timestamptz; "local dates" are plain YYYY-MM-DD strings.
 */

export const APP_TIME_ZONE = 'Asia/Ho_Chi_Minh';
const OFFSET_MINUTES = 7 * 60;
const OFFSET_MS = OFFSET_MINUTES * 60_000;
const DAY_MS = 86_400_000;

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export type TimeOfDay = 'morning' | 'afternoon' | 'evening';

export function isLocalDate(value: string): boolean {
  if (!LOCAL_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

export function isLocalTime(value: string): boolean {
  return LOCAL_TIME.test(value);
}

/** Local calendar date (YYYY-MM-DD) of an instant in Asia/Ho_Chi_Minh. */
export function toLocalDate(instant: Date): string {
  return new Date(instant.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** Local wall-clock time (HH:mm) of an instant in Asia/Ho_Chi_Minh. */
export function toLocalTime(instant: Date): string {
  return new Date(instant.getTime() + OFFSET_MS).toISOString().slice(11, 16);
}

/** Local hour (0-23). */
export function localHour(instant: Date): number {
  return new Date(instant.getTime() + OFFSET_MS).getUTCHours();
}

/** Convert a local date + wall-clock time to a UTC instant. */
export function localDateTimeToUtc(localDate: string, localTime: string): Date {
  if (!isLocalDate(localDate)) throw new RangeError(`Invalid local date: ${localDate}`);
  if (!isLocalTime(localTime)) throw new RangeError(`Invalid local time: ${localTime}`);
  return new Date(Date.parse(`${localDate}T${localTime}:00Z`) - OFFSET_MS);
}

export function addDays(localDate: string, days: number): string {
  const base = Date.parse(`${localDate}T00:00:00Z`);
  return new Date(base + days * DAY_MS).toISOString().slice(0, 10);
}

/** ISO weekday of a local date: 1 = Monday ... 7 = Sunday. */
export function isoWeekday(localDate: string): number {
  const day = new Date(`${localDate}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** Next local date (today included) that falls on the given ISO weekday. */
export function nextWeekday(fromLocalDate: string, weekday: number): string {
  const delta = (weekday - isoWeekday(fromLocalDate) + 7) % 7;
  return addDays(fromLocalDate, delta);
}

export function timeOfDayForHour(hour: number): TimeOfDay {
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

/** Local hour range [start, end) that defines each part of the day. */
export const TIME_OF_DAY_HOURS: Record<TimeOfDay, [number, number]> = {
  morning: [0, 12],
  afternoon: [12, 17],
  evening: [17, 24],
};

export function daysBetween(fromLocalDate: string, toLocalDateValue: string): number {
  return Math.round(
    (Date.parse(`${toLocalDateValue}T00:00:00Z`) - Date.parse(`${fromLocalDate}T00:00:00Z`)) /
      DAY_MS,
  );
}

export function formatLocalDate(localDate: string, locale: 'vi' | 'en'): string {
  const date = new Date(`${localDate}T12:00:00Z`);
  return new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : 'en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export function formatVnd(amount: number, locale: 'vi' | 'en'): string {
  return new Intl.NumberFormat(locale === 'vi' ? 'vi-VN' : 'en-US', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(amount);
}
