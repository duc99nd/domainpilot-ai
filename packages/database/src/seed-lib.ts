import { createHash } from 'node:crypto';
import {
  BOOKING_POLICY,
  STORE_POLICY,
  HANOI_DISTRICTS,
  addDays,
  isoWeekday,
  localDateTimeToUtc,
  normalizeText,
  toLocalDate,
} from '@careguide/shared';
import {
  CLINICS,
  PRODUCTS,
  PROVIDERS,
  SERVICES,
  SPECIALTY_SEEDS,
  type ProviderSeed,
} from './catalog/index.js';
import type { PrismaClient } from './generated/prisma/client.js';

/** Stable identifiers so reruns update rows in place instead of duplicating them. */
export const ids = {
  location: (districtSlug: string) => `loc_hanoi_${districtSlug}`,
  clinic: (slug: string) => `clinic_${slug}`,
  provider: (slug: string) => `prov_${slug}`,
  specialty: (code: string) => `spec_${code}`,
  slot: (providerSlug: string, localDate: string, time: string) =>
    `slot_${providerSlug}_${localDate.replaceAll('-', '')}_${time.replace(':', '')}`,
};

export interface GeneratedSlot {
  id: string;
  providerId: string;
  startsAt: Date;
  endsAt: Date;
  localDate: string;
  consultationType: 'IN_PERSON' | 'VIDEO';
  status: 'AVAILABLE' | 'BLOCKED';
}

function minutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h! * 60 + m!;
}

function hhmm(totalMinutes: number): string {
  return `${String(Math.floor(totalMinutes / 60)).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`;
}

/**
 * Deterministically mark roughly a quarter of slots as already taken, so the
 * calendar looks realistic. Depends only on the slot id, never on run time.
 */
function isPreTaken(slotId: string): boolean {
  const byte = createHash('sha256').update(slotId).digest()[0]!;
  return byte < 64;
}

export function generateSlotsForProvider(
  provider: ProviderSeed,
  fromLocalDate: string,
  days: number = BOOKING_POLICY.horizonDays,
): GeneratedSlot[] {
  const slots: GeneratedSlot[] = [];
  for (let offset = 0; offset < days; offset += 1) {
    const localDate = addDays(fromLocalDate, offset);
    const weekday = isoWeekday(localDate);
    for (const block of provider.schedule.filter((b) => b.weekday === weekday)) {
      for (let start = minutes(block.start); start + 30 <= minutes(block.end); start += 30) {
        const time = hhmm(start);
        const id = ids.slot(provider.slug, localDate, time);
        const startsAt = localDateTimeToUtc(localDate, time);
        slots.push({
          id,
          providerId: ids.provider(provider.slug),
          startsAt,
          endsAt: new Date(startsAt.getTime() + 30 * 60_000),
          localDate,
          consultationType: block.consultationType,
          status: isPreTaken(id) ? 'BLOCKED' : 'AVAILABLE',
        });
      }
    }
  }
  return slots;
}

export interface SeedSummary {
  clinics: number;
  providers: number;
  specialties: number;
  services: number;
  slotsCreated: number;
  slotsTotalUpcoming: number;
}

/**
 * Idempotent seed. Reference data is upserted; slots are inserted with
 * skipDuplicates, so slots that already exist (including booked ones) are never
 * modified and reruns only add the newly reachable days of the 14-day window.
 */
export async function seedDatabase(db: PrismaClient, now: Date = new Date()): Promise<SeedSummary> {
  const today = toLocalDate(now);

  for (const specialty of SPECIALTY_SEEDS) {
    const { id, ...data } = specialty;
    await db.specialty.upsert({ where: { id }, create: specialty, update: data });
  }

  for (const district of HANOI_DISTRICTS) {
    const data = {
      city: 'Hà Nội',
      citySlug: 'ha-noi',
      district: district.name,
      districtSlug: district.slug,
    };
    await db.location.upsert({
      where: { id: ids.location(district.slug) },
      create: { id: ids.location(district.slug), ...data },
      update: data,
    });
  }

  for (const clinic of CLINICS) {
    const districtName = HANOI_DISTRICTS.find((d) => d.slug === clinic.districtSlug)!.name;
    const data = {
      slug: clinic.slug,
      name: clinic.name,
      locationId: ids.location(clinic.districtSlug),
      address: clinic.address,
      phone: clinic.phone,
      openingHours: clinic.openingHours,
      languages: clinic.languages,
      amenities: clinic.amenities,
      paymentMethods: clinic.paymentMethods,
      acceptsDemoInsurance: clinic.acceptsDemoInsurance,
      descriptionVi: clinic.descriptionVi,
      descriptionEn: clinic.descriptionEn,
      searchText: normalizeText(
        `${clinic.name} ${clinic.nameEn} ${districtName} ${clinic.address}`,
      ),
    };
    await db.clinic.upsert({
      where: { id: ids.clinic(clinic.slug) },
      create: { id: ids.clinic(clinic.slug), ...data },
      update: data,
    });
  }

  for (const service of SERVICES) {
    const clinicId = ids.clinic(service.clinicSlug);
    const data = {
      clinicId,
      specialtyId: service.specialty ? ids.specialty(service.specialty) : null,
      code: service.code,
      nameVi: service.nameVi,
      nameEn: service.nameEn,
      priceVnd: service.priceVnd,
      durationMin: service.durationMin,
    };
    const id = `svc_${service.clinicSlug}_${service.code}`;
    await db.service.upsert({ where: { id }, create: { id, ...data }, update: data });
  }

  for (const [position, product] of PRODUCTS.entries()) {
    const { id, ...fields } = product;
    const { warrantyMonths } = STORE_POLICY;
    const data = {
      ...fields,
      position,
      warrantyMonths: product.category === 'cable' ? warrantyMonths.cable : warrantyMonths.default,
    };
    await db.storeProduct.upsert({ where: { id }, create: { id, ...data }, update: data });
  }

  let slotsCreated = 0;
  for (const provider of PROVIDERS) {
    const clinic = CLINICS.find((c) => c.slug === provider.clinicSlug)!;
    const specialty = SPECIALTY_SEEDS.find((s) => s.code === provider.specialty)!;
    const districtName = HANOI_DISTRICTS.find((d) => d.slug === clinic.districtSlug)!.name;
    const providerId = ids.provider(provider.slug);
    const data = {
      slug: provider.slug,
      fullName: provider.fullName,
      title: provider.title,
      specialtyId: specialty.id,
      clinicId: ids.clinic(clinic.slug),
      languages: provider.languages,
      consultationTypes: provider.consultationTypes,
      consultationFeeVnd: provider.consultationFeeVnd,
      yearsInPractice: provider.yearsInPractice,
      bioVi: provider.bioVi,
      bioEn: provider.bioEn,
      avatarHue: provider.avatarHue,
      searchText: normalizeText(
        `${provider.title} ${provider.fullName} ${specialty.nameVi} ${specialty.nameEn} ${clinic.name} ${clinic.nameEn} ${districtName}`,
      ),
    };
    await db.provider.upsert({
      where: { id: providerId },
      create: { id: providerId, ...data },
      update: data,
    });

    // Replace weekly templates (they are reference data, not user state).
    await db.providerSchedule.deleteMany({ where: { providerId } });
    await db.providerSchedule.createMany({
      data: provider.schedule.map((block, index) => ({
        id: `sched_${provider.slug}_${index}`,
        providerId,
        weekday: block.weekday,
        startTime: block.start,
        endTime: block.end,
        slotMinutes: 30,
        consultationType: block.consultationType,
      })),
    });

    const result = await db.appointmentSlot.createMany({
      data: generateSlotsForProvider(provider, today),
      skipDuplicates: true,
    });
    slotsCreated += result.count;
  }

  const slotsTotalUpcoming = await db.appointmentSlot.count({ where: { startsAt: { gt: now } } });
  return {
    clinics: CLINICS.length,
    providers: PROVIDERS.length,
    specialties: SPECIALTY_SEEDS.length,
    services: SERVICES.length,
    slotsCreated,
    slotsTotalUpcoming,
  };
}
