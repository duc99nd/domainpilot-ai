import type { Prisma } from '@careguide/database';
import {
  toLocalDate,
  toLocalTime,
  type AppointmentView,
  type ClinicSummary,
  type ProviderSummary,
  type SlotView,
  type SpecialtyCode,
} from '@careguide/shared';

export const providerInclude = {
  specialty: true,
  clinic: { include: { location: true } },
} satisfies Prisma.ProviderInclude;

export type ProviderRow = Prisma.ProviderGetPayload<{ include: typeof providerInclude }>;
export type ClinicRow = Prisma.ClinicGetPayload<{ include: { location: true } }>;

export interface SlotRow {
  id: string;
  providerId: string;
  startsAt: Date;
  endsAt: Date;
  localDate: string;
  consultationType: 'IN_PERSON' | 'VIDEO';
}

export function toSlotView(slot: SlotRow): SlotView {
  return {
    id: slot.id,
    providerId: slot.providerId,
    startsAt: slot.startsAt.toISOString(),
    endsAt: slot.endsAt.toISOString(),
    localDate: toLocalDate(slot.startsAt),
    localTime: toLocalTime(slot.startsAt),
    consultationType: slot.consultationType,
  };
}

export function toProviderSummary(
  row: ProviderRow,
  nextSlots: SlotRow[],
  availableSlotCount: number,
): ProviderSummary {
  return {
    id: row.id,
    slug: row.slug,
    fullName: row.fullName,
    title: row.title,
    specialty: {
      code: row.specialty.code as SpecialtyCode,
      nameVi: row.specialty.nameVi,
      nameEn: row.specialty.nameEn,
    },
    clinic: {
      id: row.clinic.id,
      slug: row.clinic.slug,
      name: row.clinic.name,
      district: row.clinic.location.district,
      districtSlug: row.clinic.location.districtSlug,
      city: row.clinic.location.city,
      address: row.clinic.address,
    },
    languages: row.languages,
    consultationTypes: row.consultationTypes,
    consultationFeeVnd: row.consultationFeeVnd,
    yearsInPractice: row.yearsInPractice,
    avatarHue: row.avatarHue,
    nextSlots: nextSlots.map(toSlotView),
    availableSlotCount,
  };
}

export function toClinicSummary(row: ClinicRow): ClinicSummary {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    address: row.address,
    city: row.location.city,
    district: row.location.district,
    districtSlug: row.location.districtSlug,
    languages: row.languages,
    openingHours: row.openingHours as ClinicSummary['openingHours'],
    paymentMethods: row.paymentMethods,
    amenities: row.amenities,
    acceptsDemoInsurance: row.acceptsDemoInsurance,
    phone: row.phone,
  };
}

export const appointmentInclude = {
  slot: true,
  rescheduledTo: { select: { id: true } },
  provider: { include: { specialty: true, clinic: true } },
} satisfies Prisma.AppointmentInclude;

export type AppointmentRow = Prisma.AppointmentGetPayload<{ include: typeof appointmentInclude }>;

export function toAppointmentView(row: AppointmentRow): AppointmentView {
  return {
    id: row.id,
    referenceCode: row.referenceCode,
    status: row.status,
    patientName: row.patientName,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    localDate: toLocalDate(row.startsAt),
    localTime: toLocalTime(row.startsAt),
    consultationType: row.slot.consultationType,
    provider: {
      id: row.provider.id,
      slug: row.provider.slug,
      fullName: row.provider.fullName,
      title: row.provider.title,
    },
    specialty: {
      code: row.provider.specialty.code as SpecialtyCode,
      nameVi: row.provider.specialty.nameVi,
      nameEn: row.provider.specialty.nameEn,
    },
    clinic: {
      id: row.provider.clinic.id,
      name: row.provider.clinic.name,
      address: row.provider.clinic.address,
    },
    consultationFeeVnd: row.provider.consultationFeeVnd,
    createdAt: row.createdAt.toISOString(),
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    rescheduledToId: row.rescheduledTo?.id ?? null,
  };
}
