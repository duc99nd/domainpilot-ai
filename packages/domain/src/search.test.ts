import { describe, expect, it } from 'vitest';
import { buildProviderWhere, buildSlotWindow } from './search.js';

// Monday 2026-12-21 09:00 in Hanoi (02:00 UTC)
const NOW = new Date('2026-12-21T02:00:00.000Z');

describe('buildSlotWindow', () => {
  it('starts at now + booking lead time and covers the 14-day horizon', () => {
    const window = buildSlotWindow({}, NOW);
    expect(window.earliest.toISOString()).toBe('2026-12-21T03:00:00.000Z');
    expect(window.ranges).toHaveLength(14);
    expect(window.constrained).toBe(false);
  });

  it('maps "Saturday morning" to local 00:00-12:00 windows on each Saturday', () => {
    const window = buildSlotWindow({ weekday: 6, timeOfDay: 'morning' }, NOW);
    expect(window.ranges.map((r) => r.gte.toISOString())).toEqual([
      '2026-12-25T17:00:00.000Z',
      '2027-01-01T17:00:00.000Z',
    ]);
    expect(window.ranges[0]!.lt.toISOString()).toBe('2026-12-26T05:00:00.000Z'); // 12:00 local
    expect(window.constrained).toBe(true);
  });

  it('maps "tomorrow afternoon" to 12:00-17:00 local on that date', () => {
    const window = buildSlotWindow({ date: '2026-12-22', timeOfDay: 'afternoon' }, NOW);
    expect(window.ranges).toEqual([
      { gte: new Date('2026-12-22T05:00:00.000Z'), lt: new Date('2026-12-22T10:00:00.000Z') },
    ]);
  });

  it('clips today to the lead time and drops windows already in the past', () => {
    expect(
      buildSlotWindow(
        { date: '2026-12-21', timeOfDay: 'morning' },
        NOW,
      ).ranges[0]!.gte.toISOString(),
    ).toBe('2026-12-21T03:00:00.000Z');
    expect(buildSlotWindow({ date: '2026-12-20' }, NOW).ranges).toEqual([]);
  });
});

describe('buildProviderWhere', () => {
  it('translates every structured filter into SQL conditions', () => {
    const where = buildProviderWhere(
      {
        specialty: 'dermatology',
        district: 'cau-giay',
        maxFeeVnd: 500_000,
        language: 'en',
        nameQuery: 'Ngọc',
      },
      null,
    );
    expect(where).toEqual({
      AND: [
        { specialty: { code: 'dermatology' } },
        { clinic: { location: { districtSlug: 'cau-giay' } } },
        { searchText: { contains: 'ngoc' } },
        { consultationFeeVnd: { lte: 500_000 } },
        { languages: { has: 'en' } },
      ],
    });
  });

  it('returns an unrestricted filter for empty criteria', () => {
    expect(buildProviderWhere({}, null)).toEqual({});
  });
});
