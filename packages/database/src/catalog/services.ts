import type { SpecialtyCode } from '@careguide/shared';
import { CLINICS } from './clinics.js';

/** Administrative service price list (fictional prices in VND). */
export interface ServiceSeed {
  clinicSlug: string;
  specialty: SpecialtyCode | null;
  code: string;
  nameVi: string;
  nameEn: string;
  priceVnd: number;
  durationMin: number;
}

const EXTRA_SERVICES: Partial<
  Record<SpecialtyCode, Array<Omit<ServiceSeed, 'clinicSlug' | 'specialty'>>>
> = {
  'internal-medicine': [
    {
      code: 'basic-checkup',
      nameVi: 'Gói khám sức khỏe tổng quát cơ bản',
      nameEn: 'Basic general check-up package',
      priceVnd: 1_200_000,
      durationMin: 90,
    },
  ],
  dermatology: [
    {
      code: 'skin-consult-follow-up',
      nameVi: 'Tái khám da liễu',
      nameEn: 'Dermatology follow-up visit',
      priceVnd: 200_000,
      durationMin: 20,
    },
  ],
  dentistry: [
    {
      code: 'scaling',
      nameVi: 'Lấy cao răng',
      nameEn: 'Dental scaling',
      priceVnd: 300_000,
      durationMin: 30,
    },
    {
      code: 'dental-xray',
      nameVi: 'Chụp X-quang răng',
      nameEn: 'Dental X-ray',
      priceVnd: 150_000,
      durationMin: 15,
    },
  ],
  ophthalmology: [
    {
      code: 'refraction',
      nameVi: 'Đo khúc xạ',
      nameEn: 'Refraction test',
      priceVnd: 120_000,
      durationMin: 20,
    },
  ],
  cardiology: [
    {
      code: 'ecg',
      nameVi: 'Điện tâm đồ',
      nameEn: 'Electrocardiogram (ECG)',
      priceVnd: 180_000,
      durationMin: 15,
    },
  ],
  'obstetrics-gynecology': [
    {
      code: 'ultrasound',
      nameVi: 'Siêu âm',
      nameEn: 'Ultrasound scan',
      priceVnd: 350_000,
      durationMin: 20,
    },
  ],
  pediatrics: [
    {
      code: 'growth-check',
      nameVi: 'Theo dõi tăng trưởng trẻ em',
      nameEn: 'Child growth check',
      priceVnd: 200_000,
      durationMin: 20,
    },
  ],
  ent: [
    {
      code: 'endoscopy',
      nameVi: 'Nội soi tai mũi họng',
      nameEn: 'ENT endoscopy',
      priceVnd: 250_000,
      durationMin: 20,
    },
  ],
};

export const SERVICES: ServiceSeed[] = CLINICS.flatMap((clinic) => {
  const multiplier = clinic.slug === 'lakeside' ? 2 : 1;
  return clinic.specialties.flatMap((specialty) =>
    (EXTRA_SERVICES[specialty] ?? []).map((service) => ({
      ...service,
      clinicSlug: clinic.slug,
      specialty,
      priceVnd: service.priceVnd * multiplier,
    })),
  );
});
