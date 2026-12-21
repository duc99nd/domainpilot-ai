import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@careguide/database';
import { addDays, isoWeekday, localHour, toLocalDate } from '@careguide/shared';
import { DirectoryService, ProviderSearchService } from '../src/index.js';
import { testDb } from './helpers.js';

let db: Database;
let search: ProviderSearchService;
let directory: DirectoryService;

beforeAll(() => {
  db = testDb();
  search = new ProviderSearchService(db);
  directory = new DirectoryService(db);
});
afterAll(async () => db.$disconnect());

describe('provider search against seeded data', () => {
  it('finds dermatologists in Cầu Giấy', async () => {
    const result = await search.search({ specialty: 'dermatology', district: 'cau-giay' });
    expect(result.total).toBeGreaterThanOrEqual(2);
    for (const p of result.items) {
      expect(p.specialty.code).toBe('dermatology');
      expect(p.clinic.districtSlug).toBe('cau-giay');
    }
  });

  it('respects a fee ceiling and sorts by fee', async () => {
    const result = await search.search({ maxFeeVnd: 500_000 }, { pageSize: 50 });
    expect(result.total).toBeGreaterThan(0);
    const fees = result.items.map((p) => p.consultationFeeVnd);
    expect(Math.max(...fees)).toBeLessThanOrEqual(500_000);
    expect([...fees].sort((a, b) => a - b)).toEqual(fees);
  });

  it('only returns providers with matching availability for "Saturday morning"', async () => {
    const result = await search.search({ weekday: 6, timeOfDay: 'morning' }, { pageSize: 50 });
    expect(result.total).toBeGreaterThan(0);
    for (const p of result.items) {
      expect(p.availableSlotCount).toBeGreaterThan(0);
      for (const slot of p.nextSlots) {
        expect(isoWeekday(slot.localDate)).toBe(6);
        expect(localHour(new Date(slot.startsAt))).toBeLessThan(12);
      }
    }
  });

  it('answers "who is free tomorrow afternoon" from real slots', async () => {
    const tomorrow = addDays(toLocalDate(new Date()), 1);
    const result = await search.search(
      { date: tomorrow, timeOfDay: 'afternoon' },
      { pageSize: 50 },
    );
    for (const p of result.items) {
      for (const slot of p.nextSlots) {
        expect(slot.localDate).toBe(tomorrow);
        const hour = localHour(new Date(slot.startsAt));
        expect(hour).toBeGreaterThanOrEqual(12);
        expect(hour).toBeLessThan(17);
      }
    }
  });

  it('matches names without diacritics', async () => {
    const result = await search.search({ nameQuery: 'bich ngoc' });
    expect(result.items.map((p) => p.fullName)).toContain('Hoàng Bích Ngọc');
  });

  it('filters by spoken language and consultation type', async () => {
    const result = await search.search(
      { language: 'fr', consultationType: 'VIDEO' },
      { pageSize: 50 },
    );
    for (const p of result.items) {
      expect(p.languages).toContain('fr');
      expect(p.consultationTypes).toContain('VIDEO');
    }
  });

  it('returns an empty result rather than inventing providers', async () => {
    const result = await search.search({ specialty: 'cardiology', district: 'tay-ho' });
    expect(result.total).toBe(0);
    expect(result.items).toEqual([]);
  });

  it('paginates deterministically', async () => {
    const first = await search.search({}, { page: 1, pageSize: 10 });
    const second = await search.search({}, { page: 2, pageSize: 10 });
    expect(first.total).toBe(30);
    expect(new Set([...first.items, ...second.items].map((p) => p.id)).size).toBe(20);
  });

  it('compares providers using stored data only', async () => {
    const { items } = await search.search({ specialty: 'dermatology' });
    const comparison = await directory.compareProviders(items.slice(0, 2).map((p) => p.id));
    expect(comparison.providers.map((p) => p.id)).toEqual(items.slice(0, 2).map((p) => p.id));
    expect(comparison.feeSpreadVnd).toBe(
      Math.abs(items[0]!.consultationFeeVnd - items[1]!.consultationFeeVnd),
    );
  });
});
