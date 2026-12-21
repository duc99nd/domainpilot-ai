import type { Database } from '@careguide/database';
import {
  BOOKING_POLICY,
  type Comparison,
  type ProviderDetails,
  type SearchCriteria,
  type SlotView,
} from '@careguide/shared';
import { DomainError } from './errors.js';
import { providerInclude, toClinicSummary, toProviderSummary, toSlotView } from './mappers.js';
import { ProviderSearchService, buildSlotWhere, buildSlotWindow } from './search.js';

export class DirectoryService {
  private readonly search: ProviderSearchService;

  constructor(private readonly db: Database) {
    this.search = new ProviderSearchService(db);
  }

  async getProviderDetails(idOrSlug: string, now = new Date()): Promise<ProviderDetails> {
    const row = await this.db.provider.findFirst({
      where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
      include: { ...providerInclude, clinic: { include: { location: true, services: true } } },
    });
    if (!row) throw new DomainError('NOT_FOUND', 'Provider not found');
    const slotWhere = buildSlotWhere({}, buildSlotWindow({}, now));
    const slots = await this.search.loadSlots([row.id], slotWhere, 6);
    const entry = slots.get(row.id);
    const summary = toProviderSummary(row, entry?.slots ?? [], entry?.count ?? 0);
    return {
      ...summary,
      bioVi: row.bioVi,
      bioEn: row.bioEn,
      clinicDetails: toClinicSummary(row.clinic),
      services: row.clinic.services
        .filter((s) => s.specialtyId === null || s.specialtyId === row.specialtyId)
        .map((s) => ({
          code: s.code,
          nameVi: s.nameVi,
          nameEn: s.nameEn,
          priceVnd: s.priceVnd,
          durationMin: s.durationMin,
        })),
    };
  }

  async getSlot(slotId: string): Promise<SlotView & { status: string }> {
    const slot = await this.db.appointmentSlot.findUnique({ where: { id: slotId } });
    if (!slot) throw new DomainError('NOT_FOUND', 'Slot not found');
    return { ...toSlotView(slot), status: slot.status };
  }

  /** Bookable slots for one provider, optionally restricted to a date / part of day. */
  async getAvailableSlots(
    providerIdOrSlug: string,
    criteria: Pick<SearchCriteria, 'date' | 'timeOfDay' | 'weekday' | 'consultationType'> = {},
    now = new Date(),
    limit = 60,
  ): Promise<{ providerId: string; slots: SlotView[]; dates: string[] }> {
    const provider = await this.db.provider.findFirst({
      where: { OR: [{ id: providerIdOrSlug }, { slug: providerIdOrSlug }] },
      select: { id: true },
    });
    if (!provider) throw new DomainError('NOT_FOUND', 'Provider not found');
    const window = buildSlotWindow(criteria, now);
    const where = { ...buildSlotWhere(criteria, window), providerId: provider.id };
    const [slots, dates] = await Promise.all([
      this.db.appointmentSlot.findMany({ where, orderBy: { startsAt: 'asc' }, take: limit }),
      this.db.appointmentSlot.findMany({
        where: { ...buildSlotWhere({}, buildSlotWindow({}, now)), providerId: provider.id },
        distinct: ['localDate'],
        select: { localDate: true },
        orderBy: { localDate: 'asc' },
      }),
    ]);
    return {
      providerId: provider.id,
      slots: slots.map(toSlotView),
      dates: dates.map((d) => d.localDate),
    };
  }

  /** Side-by-side administrative data. No clinical ranking is computed. */
  async compareProviders(ids: string[], now = new Date()): Promise<Comparison> {
    const unique = [...new Set(ids)].slice(0, 4);
    if (unique.length < 2)
      throw new DomainError('VALIDATION_FAILED', 'Select at least two providers to compare');
    const rows = await this.db.provider.findMany({
      where: { OR: [{ id: { in: unique } }, { slug: { in: unique } }] },
      include: providerInclude,
    });
    if (rows.length < 2) throw new DomainError('NOT_FOUND', 'Some providers were not found');
    const slotWhere = buildSlotWhere({}, buildSlotWindow({}, now));
    const slots = await this.search.loadSlots(
      rows.map((r) => r.id),
      slotWhere,
      3,
    );
    // Preserve the order the user selected.
    const ordered = unique
      .map((id) => rows.find((r) => r.id === id || r.slug === id))
      .filter((r): r is (typeof rows)[number] => Boolean(r));
    const providers = ordered.map((row) => {
      const entry = slots.get(row.id);
      return toProviderSummary(row, entry?.slots ?? [], entry?.count ?? 0);
    });
    const fees = providers.map((p) => p.consultationFeeVnd);
    return { providers, feeSpreadVnd: Math.max(...fees) - Math.min(...fees) };
  }

  async listClinics() {
    const rows = await this.db.clinic.findMany({
      include: { location: true },
      orderBy: { name: 'asc' },
    });
    return rows.map(toClinicSummary);
  }

  async getClinic(idOrSlug: string) {
    const row = await this.db.clinic.findFirst({
      where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
      include: { location: true, services: true, providers: { include: { specialty: true } } },
    });
    if (!row) throw new DomainError('NOT_FOUND', 'Clinic not found');
    return {
      ...toClinicSummary(row),
      descriptionVi: row.descriptionVi,
      descriptionEn: row.descriptionEn,
      services: row.services.map((s) => ({
        code: s.code,
        nameVi: s.nameVi,
        nameEn: s.nameEn,
        priceVnd: s.priceVnd,
        durationMin: s.durationMin,
      })),
      providers: row.providers.map((p) => ({
        id: p.id,
        slug: p.slug,
        fullName: p.fullName,
        title: p.title,
        specialtyCode: p.specialty.code,
      })),
    };
  }

  /** Clinics filtered deterministically (district, weekday opening, language). */
  async searchClinics(filter: {
    district?: string;
    openOn?: 'sat' | 'sun';
    language?: string;
    nameQuery?: string;
  }) {
    const clinics = await this.listClinics();
    return clinics.filter((clinic) => {
      if (filter.district && clinic.districtSlug !== filter.district) return false;
      if (filter.openOn && !clinic.openingHours[filter.openOn]) return false;
      if (filter.language && !clinic.languages.includes(filter.language)) return false;
      if (filter.nameQuery && !clinic.name.toLowerCase().includes(filter.nameQuery.toLowerCase()))
        return false;
      return true;
    });
  }

  async listSpecialties() {
    return this.db.specialty.findMany({
      orderBy: { nameVi: 'asc' },
      select: { code: true, nameVi: true, nameEn: true },
    });
  }

  async listDistricts() {
    return this.db.location.findMany({
      orderBy: { district: 'asc' },
      select: { districtSlug: true, district: true, city: true },
    });
  }

  get horizonDays(): number {
    return BOOKING_POLICY.horizonDays;
  }
}
