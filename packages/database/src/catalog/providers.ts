import type { SpecialtyCode } from '@careguide/shared';
import { CLINICS, type WeekdayKey } from './clinics.js';

/**
 * Thirty fictional providers, generated deterministically from fixed tables.
 * The names are composed from common Vietnamese name parts and do not refer to
 * real people. Bios describe administrative facts only (languages, hours,
 * consultation formats), never clinical quality.
 */

export interface ScheduleBlock {
  weekday: number; // ISO 1-7
  start: string;
  end: string;
  consultationType: 'IN_PERSON' | 'VIDEO';
}

export interface ProviderSeed {
  slug: string;
  fullName: string;
  title: string;
  specialty: SpecialtyCode;
  clinicSlug: string;
  languages: string[];
  consultationTypes: Array<'IN_PERSON' | 'VIDEO'>;
  consultationFeeVnd: number;
  yearsInPractice: number;
  avatarHue: number;
  schedule: ScheduleBlock[];
  bioVi: string;
  bioEn: string;
}

/** Clinic/specialty assignments in a fixed order (30 entries). */
const ASSIGNMENTS: Array<[string, SpecialtyCode]> = [
  ['moc-lan', 'internal-medicine'],
  ['moc-lan', 'dermatology'],
  ['moc-lan', 'ent'],
  ['moc-lan', 'pediatrics'],
  ['thien-thanh', 'dermatology'],
  ['thien-thanh', 'dermatology'],
  ['thien-thanh', 'dermatology'],
  ['tre-xanh', 'pediatrics'],
  ['tre-xanh', 'pediatrics'],
  ['tre-xanh', 'ent'],
  ['nhip-xanh', 'cardiology'],
  ['nhip-xanh', 'internal-medicine'],
  ['van-ha', 'dentistry'],
  ['van-ha', 'dentistry'],
  ['sao-khue', 'ophthalmology'],
  ['sao-khue', 'ophthalmology'],
  ['lakeside', 'internal-medicine'],
  ['lakeside', 'dermatology'],
  ['lakeside', 'pediatrics'],
  ['lakeside', 'obstetrics-gynecology'],
  ['an-nhien', 'obstetrics-gynecology'],
  ['an-nhien', 'obstetrics-gynecology'],
  ['hac-vang', 'internal-medicine'],
  ['hac-vang', 'cardiology'],
  ['hac-vang', 'ent'],
  ['hac-vang', 'ophthalmology'],
  ['ngan-hanh', 'internal-medicine'],
  ['ngan-hanh', 'pediatrics'],
  ['ngan-hanh', 'dentistry'],
  ['ngan-hanh', 'dermatology'],
];

const NAMES = [
  'Nguyễn Minh Châu',
  'Trần Quốc Bảo',
  'Lê Thu Trang',
  'Phạm Gia Huy',
  'Hoàng Bích Ngọc',
  'Vũ Đức Anh',
  'Đặng Thảo Vy',
  'Bùi Khánh Linh',
  'Đỗ Hải Nam',
  'Ngô Phương Thảo',
  'Dương Tuấn Kiệt',
  'Lý Hồng Nhung',
  'Mai Thanh Tùng',
  'Đinh Ngọc Ánh',
  'Tạ Quang Vinh',
  'Hà Mỹ Duyên',
  'Lương Bảo Khánh',
  'Trịnh Lan Anh',
  'Phan Đăng Khoa',
  'Cao Thùy Dương',
  'Kiều Minh Tâm',
  'Lâm Ngọc Hân',
  'Tôn Thất Long',
  'Quách Diệu Linh',
  'Vương Hoàng Sơn',
  'Chu Thanh Hương',
  'Triệu Gia Bảo',
  'La Kim Oanh',
  'Mạc Văn Thịnh',
  'Doãn Hà My',
];

const TITLES = ['BS.', 'ThS. BS.', 'BS. CKI', 'BS. CKII', 'TS. BS.'];

const BASE_FEE: Record<SpecialtyCode, number> = {
  'internal-medicine': 300_000,
  dermatology: 350_000,
  pediatrics: 300_000,
  cardiology: 450_000,
  ent: 300_000,
  dentistry: 250_000,
  ophthalmology: 350_000,
  'obstetrics-gynecology': 400_000,
};

/** Weekly patterns; blocks are clipped to the clinic's opening hours. */
const PATTERNS: ScheduleBlock[][] = [
  [
    ...[1, 3, 5].map((d) => block(d, '08:00', '11:30')),
    ...[2, 4].map((d) => block(d, '13:30', '16:30')),
    block(6, '08:00', '11:00'),
  ],
  [
    ...[2, 4].map((d) => block(d, '08:00', '11:30')),
    ...[1, 3, 5].map((d) => block(d, '13:30', '17:00')),
    block(7, '14:00', '16:30'),
  ],
  [...[1, 2, 3, 4, 5].map((d) => block(d, '14:00', '17:00')), block(6, '08:00', '11:30')],
  [
    ...[1, 3].map((d) => block(d, '08:00', '11:00')),
    ...[2, 4, 5].map((d) => block(d, '17:30', '20:00')),
    block(7, '09:00', '11:30'),
  ],
  [
    ...[1, 2, 3, 4, 5].map((d) => block(d, '08:00', '11:00')),
    block(6, '13:30', '16:00'),
    block(7, '14:00', '16:30'),
  ],
  [
    ...[3, 5].map((d) => block(d, '08:00', '11:30')),
    ...[1, 4].map((d) => block(d, '13:30', '17:00')),
    block(6, '14:00', '16:00'),
  ],
];

function block(
  weekday: number,
  start: string,
  end: string,
  consultationType: 'IN_PERSON' | 'VIDEO' = 'IN_PERSON',
): ScheduleBlock {
  return { weekday, start, end, consultationType };
}

const WEEKDAY_KEYS: WeekdayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

function clipToOpeningHours(blocks: ScheduleBlock[], clinicSlug: string): ScheduleBlock[] {
  const clinic = CLINICS.find((c) => c.slug === clinicSlug);
  if (!clinic) throw new Error(`Unknown clinic ${clinicSlug}`);
  const clipped: ScheduleBlock[] = [];
  for (const item of blocks) {
    const hours = clinic.openingHours[WEEKDAY_KEYS[item.weekday - 1]!];
    if (!hours) continue;
    const start = item.start > hours[0] ? item.start : hours[0];
    const end = item.end < hours[1] ? item.end : hours[1];
    // Keep only blocks with room for at least one 30-minute slot.
    if (toMinutes(end) - toMinutes(start) >= 30) clipped.push({ ...item, start, end });
  }
  return clipped;
}

function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h! * 60 + m!;
}

function slugFor(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

const LANGUAGE_NAMES_VI: Record<string, string> = {
  vi: 'tiếng Việt',
  en: 'tiếng Anh',
  fr: 'tiếng Pháp',
  ja: 'tiếng Nhật',
  ko: 'tiếng Hàn',
};
const LANGUAGE_NAMES_EN: Record<string, string> = {
  vi: 'Vietnamese',
  en: 'English',
  fr: 'French',
  ja: 'Japanese',
  ko: 'Korean',
};

export const PROVIDERS: ProviderSeed[] = ASSIGNMENTS.map(([clinicSlug, specialty], index) => {
  const clinic = CLINICS.find((c) => c.slug === clinicSlug)!;
  const fullName = NAMES[index]!;
  const title = TITLES[(index * 3) % TITLES.length]!;
  const international = clinicSlug === 'lakeside';

  // Languages: always Vietnamese; English for about half; clinic extras for Lakeside / Sao Khue.
  const languages = ['vi'];
  if (international || index % 2 === 0) languages.push('en');
  if (international) languages.push(index % 2 === 0 ? 'fr' : 'ja');
  if (clinicSlug === 'sao-khue' && index % 2 === 1) languages.push('fr');
  const spoken = languages.filter((l) => clinic.languages.includes(l) || l === 'vi');

  const offersVideo = index % 3 === 1 && specialty !== 'dentistry' && specialty !== 'ophthalmology';
  const consultationTypes: Array<'IN_PERSON' | 'VIDEO'> = offersVideo
    ? ['IN_PERSON', 'VIDEO']
    : ['IN_PERSON'];

  const seniority = TITLES.indexOf(title);
  const fee =
    Math.round(
      (BASE_FEE[specialty] * (international ? 2 : 1) + seniority * 50_000 + (index % 4) * 25_000) /
        10_000,
    ) * 10_000;

  const schedule = clipToOpeningHours(PATTERNS[index % PATTERNS.length]!, clinicSlug);
  if (offersVideo) schedule.push(block(2, '19:00', '20:30', 'VIDEO'));

  const yearsInPractice = 4 + ((index * 7) % 19);
  const langVi = spoken.map((l) => LANGUAGE_NAMES_VI[l]).join(', ');
  const langEn = spoken.map((l) => LANGUAGE_NAMES_EN[l]).join(', ');
  const videoVi = offersVideo ? ' Có nhận tư vấn qua video vào tối thứ Ba.' : '';
  const videoEn = offersVideo ? ' Also offers video consultations on Tuesday evenings.' : '';

  return {
    slug: slugFor(fullName),
    fullName,
    title,
    specialty,
    clinicSlug,
    languages: spoken,
    consultationTypes,
    consultationFeeVnd: fee,
    yearsInPractice,
    avatarHue: (index * 47) % 360,
    schedule,
    bioVi: `${title} ${fullName} làm việc tại ${clinic.name}. Giao tiếp bằng ${langVi}. Lịch khám được công bố trước 14 ngày.${videoVi} (Nhân vật hư cấu dùng cho bản demo.)`,
    bioEn: `${title} ${fullName} consults at ${clinic.nameEn}. Speaks ${langEn}. Appointment slots are published 14 days ahead.${videoEn} (Fictional profile for this demo.)`,
  };
});
