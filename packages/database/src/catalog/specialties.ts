import { SPECIALTIES } from '@careguide/shared';

const DESCRIPTIONS: Record<string, [string, string]> = {
  dermatology: [
    'Khám các vấn đề về da, tóc và móng.',
    'Appointments for skin, hair and nail concerns.',
  ],
  pediatrics: [
    'Khám cho trẻ sơ sinh, trẻ nhỏ và thanh thiếu niên.',
    'Appointments for babies, children and teenagers.',
  ],
  cardiology: ['Khám chuyên khoa tim mạch.', 'Heart and circulation specialist appointments.'],
  ent: ['Khám tai, mũi, họng.', 'Ear, nose and throat appointments.'],
  dentistry: ['Khám và chăm sóc răng miệng.', 'Dental check-ups and care.'],
  ophthalmology: ['Khám mắt và đo thị lực.', 'Eye examinations and vision tests.'],
  'obstetrics-gynecology': [
    'Khám sản phụ khoa và sức khỏe phụ nữ.',
    'Obstetrics and women’s health appointments.',
  ],
  'internal-medicine': [
    'Khám nội khoa và khám sức khỏe tổng quát.',
    'Internal medicine and general check-ups.',
  ],
};

export const SPECIALTY_SEEDS = SPECIALTIES.map((item) => ({
  id: `spec_${item.code}`,
  code: item.code,
  nameVi: item.nameVi,
  nameEn: item.nameEn,
  descriptionVi: DESCRIPTIONS[item.code]![0],
  descriptionEn: DESCRIPTIONS[item.code]![1],
  synonyms: item.terms,
}));
