import { describe, expect, it } from 'vitest';
import {
  addDays,
  isLocalDate,
  isoWeekday,
  localDateTimeToUtc,
  nextWeekday,
  timeOfDayForHour,
  toLocalDate,
  toLocalTime,
} from './time.js';

describe('Asia/Ho_Chi_Minh conversions', () => {
  it('converts local wall-clock time to UTC with a fixed +07:00 offset', () => {
    expect(localDateTimeToUtc('2026-03-14', '08:30').toISOString()).toBe(
      '2026-03-14T01:30:00.000Z',
    );
  });

  it('maps late-evening UTC instants to the next local date', () => {
    const instant = new Date('2026-03-14T18:30:00.000Z');
    expect(toLocalDate(instant)).toBe('2026-03-15');
    expect(toLocalTime(instant)).toBe('01:30');
  });

  it('round-trips local date and time', () => {
    const instant = localDateTimeToUtc('2026-12-31', '23:45');
    expect(toLocalDate(instant)).toBe('2026-12-31');
    expect(toLocalTime(instant)).toBe('23:45');
  });

  it('rejects impossible dates', () => {
    expect(isLocalDate('2026-02-30')).toBe(false);
    expect(isLocalDate('2026-02-28')).toBe(true);
    expect(() => localDateTimeToUtc('2026-13-01', '08:00')).toThrow(RangeError);
  });
});

describe('calendar helpers', () => {
  it('computes ISO weekdays and the next matching weekday', () => {
    expect(isoWeekday('2026-12-21')).toBe(1); // Monday
    expect(isoWeekday('2026-12-27')).toBe(7); // Sunday
    expect(nextWeekday('2026-12-21', 6)).toBe('2026-12-26');
    expect(nextWeekday('2026-12-26', 6)).toBe('2026-12-26');
  });

  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });

  it('buckets hours into parts of the day', () => {
    expect(timeOfDayForHour(8)).toBe('morning');
    expect(timeOfDayForHour(12)).toBe('afternoon');
    expect(timeOfDayForHour(17)).toBe('evening');
  });
});
