import type { SpecialtyCode } from './schemas.js';

/**
 * Bilingual domain vocabulary. Terms are written naturally; matching code folds
 * them with normalizeText, so "da liễu", "da lieu" and "Da Liễu" all match.
 */

export interface SpecialtyVocabulary {
  code: SpecialtyCode;
  nameVi: string;
  nameEn: string;
  terms: string[];
}

export const SPECIALTIES: SpecialtyVocabulary[] = [
  {
    code: 'dermatology',
    nameVi: 'Da liễu',
    nameEn: 'Dermatology',
    terms: [
      'da liễu',
      'da lieu',
      'bác sĩ da',
      'khám da',
      'dermatology',
      'dermatologist',
      'skin doctor',
      'skin clinic',
    ],
  },
  {
    code: 'pediatrics',
    nameVi: 'Nhi khoa',
    nameEn: 'Pediatrics',
    terms: [
      'nhi khoa',
      'khoa nhi',
      'bác sĩ nhi',
      'trẻ em',
      'pediatrics',
      'paediatrics',
      'pediatrician',
      'paediatrician',
      'child doctor',
      'children',
      'kids doctor',
    ],
  },
  {
    code: 'cardiology',
    nameVi: 'Tim mạch',
    nameEn: 'Cardiology',
    terms: ['tim mạch', 'bác sĩ tim', 'cardiology', 'cardiologist', 'heart doctor'],
  },
  {
    code: 'ent',
    nameVi: 'Tai mũi họng',
    nameEn: 'Ear, nose & throat',
    terms: [
      'tai mũi họng',
      'tai mui hong',
      'tmh',
      'ent',
      'otolaryngology',
      'otolaryngologist',
      'ear nose throat',
    ],
  },
  {
    code: 'dentistry',
    nameVi: 'Răng hàm mặt',
    nameEn: 'Dentistry',
    terms: ['răng hàm mặt', 'nha khoa', 'nha sĩ', 'răng', 'dentist', 'dentistry', 'dental'],
  },
  {
    code: 'ophthalmology',
    nameVi: 'Mắt',
    nameEn: 'Ophthalmology',
    terms: [
      'nhãn khoa',
      'chuyên khoa mắt',
      'bác sĩ mắt',
      'khám mắt',
      'ophthalmology',
      'ophthalmologist',
      'eye doctor',
      'eye clinic',
    ],
  },
  {
    code: 'obstetrics-gynecology',
    nameVi: 'Sản phụ khoa',
    nameEn: 'Obstetrics & gynecology',
    terms: [
      'sản phụ khoa',
      'sản khoa',
      'phụ khoa',
      'obstetrics',
      'gynecology',
      'gynaecology',
      'gynecologist',
      'obgyn',
      'ob-gyn',
    ],
  },
  {
    code: 'internal-medicine',
    nameVi: 'Nội khoa',
    nameEn: 'Internal medicine',
    terms: [
      'nội khoa',
      'nội tổng quát',
      'khám tổng quát',
      'bác sĩ nội',
      'internal medicine',
      'general practitioner',
      'general check-up',
      'internist',
    ],
  },
];

export interface DistrictVocabulary {
  slug: string;
  name: string;
  terms: string[];
}

/**
 * Familiar Hanoi area names. Since the 2025 administrative reform Hanoi is
 * organised by wards; the demo keeps these widely used area names as a
 * "district" filter because that is how people still describe locations.
 */
export const HANOI_DISTRICTS: DistrictVocabulary[] = [
  { slug: 'cau-giay', name: 'Cầu Giấy', terms: ['cầu giấy', 'cau giay', 'caugiay'] },
  { slug: 'dong-da', name: 'Đống Đa', terms: ['đống đa', 'dong da'] },
  { slug: 'ba-dinh', name: 'Ba Đình', terms: ['ba đình', 'ba dinh'] },
  {
    slug: 'hoan-kiem',
    name: 'Hoàn Kiếm',
    terms: ['hoàn kiếm', 'hoan kiem', 'old quarter', 'phố cổ'],
  },
  { slug: 'hai-ba-trung', name: 'Hai Bà Trưng', terms: ['hai bà trưng', 'hai ba trung'] },
  { slug: 'tay-ho', name: 'Tây Hồ', terms: ['tây hồ', 'tay ho', 'west lake', 'hồ tây'] },
  { slug: 'thanh-xuan', name: 'Thanh Xuân', terms: ['thanh xuân', 'thanh xuan'] },
  {
    slug: 'nam-tu-liem',
    name: 'Nam Từ Liêm',
    terms: ['nam từ liêm', 'nam tu liem', 'my dinh', 'mỹ đình'],
  },
];

export const SPOKEN_LANGUAGES: Array<{
  code: string;
  nameVi: string;
  nameEn: string;
  terms: string[];
}> = [
  {
    code: 'en',
    nameVi: 'Tiếng Anh',
    nameEn: 'English',
    terms: ['tiếng anh', 'english', 'nói tiếng anh', 'english-speaking', 'english speaking'],
  },
  { code: 'fr', nameVi: 'Tiếng Pháp', nameEn: 'French', terms: ['tiếng pháp', 'french'] },
  { code: 'ja', nameVi: 'Tiếng Nhật', nameEn: 'Japanese', terms: ['tiếng nhật', 'japanese'] },
  { code: 'ko', nameVi: 'Tiếng Hàn', nameEn: 'Korean', terms: ['tiếng hàn', 'korean'] },
  {
    code: 'zh',
    nameVi: 'Tiếng Trung',
    nameEn: 'Chinese',
    terms: ['tiếng trung', 'chinese', 'mandarin'],
  },
];

export function specialtyName(code: string, locale: 'vi' | 'en'): string {
  const match = SPECIALTIES.find((item) => item.code === code);
  if (!match) return code;
  return locale === 'vi' ? match.nameVi : match.nameEn;
}

export function districtName(slug: string): string {
  return HANOI_DISTRICTS.find((item) => item.slug === slug)?.name ?? slug;
}
