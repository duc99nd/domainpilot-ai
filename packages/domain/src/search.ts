import type { Database, Prisma } from '@careguide/database';
import {
  BOOKING_POLICY,
  TIME_OF_DAY_HOURS,
  addDays,
  isoWeekday,
  localDateTimeToUtc,
  normalizeText,
  toLocalDate,
  type SearchCriteria,
  type SearchResult,
} from '@careguide/shared';
import { providerInclude, toProviderSummary, type SlotRow } from './mappers.js';

export interface TimeRange {
  gte: Date;
  lt: Date;
}

export interface SlotWindow {
  /** Earliest bookable instant (now + booking lead time). */
  earliest: Date;
  /** Local-time ranges that satisfy the date / weekday / time-of-day filters. */
  ranges: TimeRange[];
  /** True when the user asked for a specific date, weekday or part of day. */
  constrained: boolean;
}

function localMidnight(localDate: string): Date {
  return localDateTimeToUtc(localDate, '00:00');
}

/**
 * Translate date-related criteria into UTC ranges. Pure, so it is unit-tested
 * directly: "Saturday morning" becomes the 08:00-12:00 local windows of every
 * Saturday inside the 14-day publication horizon.
 */
export function buildSlotWindow(criteria: SearchCriteria, now: Date): SlotWindow {
  const earliest = new Date(now.getTime() + BOOKING_POLICY.bookingLeadMinutes * 60_000);
  const today = toLocalDate(now);
  const horizon = Array.from({ length: BOOKING_POLICY.horizonDays }, (_, i) => addDays(today, i));

  let dates = horizon;
  if (criteria.date) dates = [criteria.date];
  else if (criteria.weekday) dates = horizon.filter((d) => isoWeekday(d) === criteria.weekday);

  const ranges = dates
    .map((date): TimeRange => {
      if (criteria.timeOfDay) {
        const [startHour, endHour] = TIME_OF_DAY_HOURS[criteria.timeOfDay];
        const start = localMidnight(date).getTime() + startHour * 3_600_000;
        return {
          gte: new Date(start),
          lt: new Date(localMidnight(date).getTime() + endHour * 3_600_000),
        };
      }
      return { gte: localMidnight(date), lt: localMidnight(addDays(date, 1)) };
    })
    .map((range) => ({ gte: range.gte < earliest ? earliest : range.gte, lt: range.lt }))
    .filter((range) => range.gte < range.lt);

  return {
    earliest,
    ranges,
    constrained: Boolean(criteria.date || criteria.weekday || criteria.timeOfDay),
  };
}

export function buildSlotWhere(
  criteria: SearchCriteria,
  window: SlotWindow,
): Prisma.AppointmentSlotWhereInput {
  return {
    status: 'AVAILABLE',
    startsAt: { gte: window.earliest },
    // An empty OR matches nothing in Prisma, which is the correct result for a
    // window that falls entirely outside the horizon.
    OR: window.ranges.map((range) => ({ startsAt: { gte: range.gte, lt: range.lt } })),
    ...(criteria.consultationType ? { consultationType: criteria.consultationType } : {}),
  };
}

/** Structured filters are deterministic SQL; no model is involved in matching. */
export function buildProviderWhere(
  criteria: SearchCriteria,
  slotWhere: Prisma.AppointmentSlotWhereInput | null,
): Prisma.ProviderWhereInput {
  const and: Prisma.ProviderWhereInput[] = [];
  if (criteria.specialty) and.push({ specialty: { code: criteria.specialty } });
  if (criteria.district) and.push({ clinic: { location: { districtSlug: criteria.district } } });
  if (criteria.city)
    and.push({
      clinic: { location: { citySlug: normalizeText(criteria.city).replace(/\s+/g, '-') } },
    });
  if (criteria.clinicSlug) and.push({ clinic: { slug: criteria.clinicSlug } });
  if (criteria.nameQuery) and.push({ searchText: { contains: normalizeText(criteria.nameQuery) } });
  if (criteria.minFeeVnd !== undefined)
    and.push({ consultationFeeVnd: { gte: criteria.minFeeVnd } });
  if (criteria.maxFeeVnd !== undefined)
    and.push({ consultationFeeVnd: { lte: criteria.maxFeeVnd } });
  if (criteria.language) and.push({ languages: { has: criteria.language } });
  if (criteria.consultationType)
    and.push({ consultationTypes: { has: criteria.consultationType } });
  if (slotWhere) and.push({ slots: { some: slotWhere } });
  return and.length > 0 ? { AND: and } : {};
}

export type ProviderSort = 'fee_asc' | 'fee_desc' | 'name';

export interface SearchOptions {
  page?: number;
  pageSize?: number;
  sort?: ProviderSort;
  /** How many upcoming matching slots to attach to each provider. */
  slotsPerProvider?: number;
  now?: Date;
}

export class ProviderSearchService {
  constructor(private readonly db: Database) {}

  async search(criteria: SearchCriteria, options: SearchOptions = {}): Promise<SearchResult> {
    const now = options.now ?? new Date();
    const page = options.page ?? 1;
    const pageSize = options.pageSize ?? 12;
    const window = buildSlotWindow(criteria, now);
    const slotWhere = buildSlotWhere(criteria, window);
    const needsAvailability = window.constrained;
    const where = buildProviderWhere(criteria, needsAvailability ? slotWhere : null);

    const orderBy: Prisma.ProviderOrderByWithRelationInput[] =
      options.sort === 'fee_desc'
        ? [{ consultationFeeVnd: 'desc' }, { fullName: 'asc' }]
        : options.sort === 'name'
          ? [{ fullName: 'asc' }]
          : [{ consultationFeeVnd: 'asc' }, { fullName: 'asc' }];

    const [total, rows] = await Promise.all([
      this.db.provider.count({ where }),
      this.db.provider.findMany({
        where,
        include: providerInclude,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const slotsByProvider = await this.loadSlots(
      rows.map((r) => r.id),
      slotWhere,
      options.slotsPerProvider ?? 4,
    );

    return {
      criteria,
      total,
      page,
      pageSize,
      items: rows.map((row) => {
        const entry = slotsByProvider.get(row.id);
        return toProviderSummary(row, entry?.slots ?? [], entry?.count ?? 0);
      }),
    };
  }

  /** Upcoming matching slots and their count, for a set of providers. */
  async loadSlots(
    providerIds: string[],
    slotWhere: Prisma.AppointmentSlotWhereInput,
    perProvider: number,
  ): Promise<Map<string, { slots: SlotRow[]; count: number }>> {
    const result = new Map<string, { slots: SlotRow[]; count: number }>();
    if (providerIds.length === 0) return result;
    const [counts, slots] = await Promise.all([
      this.db.appointmentSlot.groupBy({
        by: ['providerId'],
        where: { ...slotWhere, providerId: { in: providerIds } },
        _count: { _all: true },
      }),
      Promise.all(
        providerIds.map((providerId) =>
          this.db.appointmentSlot.findMany({
            where: { ...slotWhere, providerId },
            orderBy: { startsAt: 'asc' },
            take: perProvider,
          }),
        ),
      ),
    ]);
    providerIds.forEach((id, index) => {
      result.set(id, {
        slots: slots[index] ?? [],
        count: counts.find((c) => c.providerId === id)?._count._all ?? 0,
      });
    });
    return result;
  }
}
