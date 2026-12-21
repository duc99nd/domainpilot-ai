/**
 * Renders the per-clinic knowledge-base documents from the same catalog that
 * seeds the database, so opening hours, parking fees and payment methods in the
 * documents can never disagree with the structured data.
 *
 * Usage: pnpm --filter @careguide/database kb:generate
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HANOI_DISTRICTS, specialtyName } from '@careguide/shared';
import { CLINICS, type ClinicSeed, type WeekdayKey } from './clinics.js';
import { PROVIDERS } from './providers.js';

const ROOT = fileURLToPath(new URL('../../../../data/knowledge-base/clinics', import.meta.url));

const DAY_VI: Record<WeekdayKey, string> = {
  mon: 'Thứ Hai',
  tue: 'Thứ Ba',
  wed: 'Thứ Tư',
  thu: 'Thứ Năm',
  fri: 'Thứ Sáu',
  sat: 'Thứ Bảy',
  sun: 'Chủ nhật',
};
const DAY_EN: Record<WeekdayKey, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

const PAYMENT_VI: Record<string, string> = {
  cash: 'Tiền mặt (VND)',
  napas: 'Thẻ ATM nội địa (NAPAS)',
  'visa-mastercard': 'Thẻ Visa/Mastercard',
  vietqr: 'Chuyển khoản qua mã QR (VietQR)',
  momo: 'Ví điện tử MoMo',
  zalopay: 'Ví điện tử ZaloPay',
  'international-cards': 'Thẻ quốc tế (JCB, American Express)',
};
const PAYMENT_EN: Record<string, string> = {
  cash: 'Cash (VND)',
  napas: 'Domestic ATM cards (NAPAS)',
  'visa-mastercard': 'Visa/Mastercard',
  vietqr: 'Bank transfer by QR code (VietQR)',
  momo: 'MoMo e-wallet',
  zalopay: 'ZaloPay e-wallet',
  'international-cards': 'International cards (JCB, American Express)',
};

function frontMatter(title: string, docType: string, language: string, clinic: string): string {
  return `---\ntitle: ${title}\ndocType: ${docType}\nlanguage: ${language}\nclinic: ${clinic}\n---\n\n# ${title}\n\n`;
}

function hoursTable(clinic: ClinicSeed, locale: 'vi' | 'en'): string {
  const days = (Object.keys(DAY_EN) as WeekdayKey[]).map((day) => {
    const hours = clinic.openingHours[day];
    const label = locale === 'vi' ? DAY_VI[day] : DAY_EN[day];
    const value = hours ? `${hours[0]}–${hours[1]}` : locale === 'vi' ? 'Nghỉ' : 'Closed';
    return `- ${label}: ${value}`;
  });
  return days.join('\n');
}

function district(clinic: ClinicSeed): string {
  return HANOI_DISTRICTS.find((d) => d.slug === clinic.districtSlug)!.name;
}

function render(clinic: ClinicSeed): Array<[string, string]> {
  const providers = PROVIDERS.filter((p) => p.clinicSlug === clinic.slug);
  const specVi = clinic.specialties.map((s) => specialtyName(s, 'vi')).join(', ');
  const specEn = clinic.specialties.map((s) => specialtyName(s, 'en')).join(', ');
  const weekend = clinic.openingHours.sat || clinic.openingHours.sun;
  const sat = clinic.openingHours.sat;
  const sun = clinic.openingHours.sun;
  const providersVi = providers
    .map((p) => `- ${p.title} ${p.fullName} — ${specialtyName(p.specialty, 'vi')}`)
    .join('\n');
  const providersEn = providers
    .map((p) => `- ${p.title} ${p.fullName} — ${specialtyName(p.specialty, 'en')}`)
    .join('\n');

  const docs: Array<[string, string]> = [];

  docs.push([
    'opening-hours.vi.md',
    frontMatter(`Giờ làm việc và đặt lịch tại ${clinic.name}`, 'opening-hours', 'vi', clinic.slug) +
      `${clinic.name} (${clinic.address}) là phòng khám hư cấu dùng cho bản demo. ${clinic.descriptionVi}\n\n` +
      `## Giờ mở cửa\n\nGiờ làm việc theo giờ Hà Nội (GMT+7):\n\n${hoursTable(clinic, 'vi')}\n\n` +
      `${sat ? `Phòng khám có làm việc sáng thứ Bảy (${sat[0]}–${sat[1]}).` : 'Phòng khám không làm việc vào thứ Bảy.'} ` +
      `${sun ? `Chủ nhật mở cửa ${sun[0]}–${sun[1]}.` : 'Chủ nhật phòng khám nghỉ.'}\n\n` +
      `## Chuyên khoa và bác sĩ\n\nChuyên khoa: ${specVi}.\n\n${providersVi}\n\n` +
      `## Đặt lịch\n\nLịch khám được công bố trước 14 ngày theo khung 30 phút. Bạn có thể đặt lịch qua trợ lý CareGuide hoặc trang bác sĩ; lịch hẹn chỉ được tạo sau khi bạn bấm Xác nhận. Vui lòng đến trước 15 phút để làm thủ tục. Số điện thoại (hư cấu): ${clinic.phone}.\n`,
  ]);
  docs.push([
    'opening-hours.en.md',
    frontMatter(
      `Opening hours and booking at ${clinic.nameEn}`,
      'opening-hours',
      'en',
      clinic.slug,
    ) +
      `${clinic.nameEn} (${clinic.address}) is a fictional clinic used in this demo. ${clinic.descriptionEn}\n\n` +
      `## Opening hours\n\nHours are in Hanoi time (GMT+7):\n\n${hoursTable(clinic, 'en')}\n\n` +
      `${sat ? `The clinic is open on Saturday (${sat[0]}–${sat[1]}).` : 'The clinic is closed on Saturdays.'} ` +
      `${sun ? `On Sunday it opens ${sun[0]}–${sun[1]}.` : 'It is closed on Sundays.'}${weekend ? '' : ' Weekend visits are not available.'}\n\n` +
      `## Specialties and providers\n\nSpecialties: ${specEn}.\n\n${providersEn}\n\n` +
      `## Booking\n\nSlots are published 14 days ahead in 30-minute steps. Book through the CareGuide assistant or a provider page; an appointment is only created after you press Confirm. Please arrive 15 minutes early for check-in. Phone (fictional): ${clinic.phone}.\n`,
  ]);

  docs.push([
    'parking.vi.md',
    frontMatter(`Gửi xe và đường đến ${clinic.name}`, 'parking', 'vi', clinic.slug) +
      `## Địa chỉ\n\n${clinic.address} (khu vực ${district(clinic)}).\n\n` +
      `## Gửi xe\n\n${clinic.parkingVi}\n\n## Phương tiện công cộng\n\n${clinic.transitVi} Thông tin tuyến xe chỉ mang tính minh họa cho bản demo.\n`,
  ]);
  docs.push([
    'parking.en.md',
    frontMatter(`Parking and directions for ${clinic.nameEn}`, 'parking', 'en', clinic.slug) +
      `## Address\n\n${clinic.address} (${district(clinic)} area).\n\n` +
      `## Parking\n\n${clinic.parkingEn}\n\n## Public transport\n\n${clinic.transitEn} Route details are illustrative for the demo.\n`,
  ]);

  docs.push([
    'accessibility.vi.md',
    frontMatter(`Hỗ trợ tiếp cận tại ${clinic.name}`, 'accessibility', 'vi', clinic.slug) +
      `## Tiếp cận cho người khuyết tật và người cao tuổi\n\n${clinic.accessibilityVi}\n\n` +
      `## Ngôn ngữ hỗ trợ\n\nNhân viên lễ tân hỗ trợ: ${clinic.languages.map((l) => ({ vi: 'tiếng Việt', en: 'tiếng Anh', fr: 'tiếng Pháp', ja: 'tiếng Nhật', ko: 'tiếng Hàn' })[l]).join(', ')}.\n\n` +
      `## Cần hỗ trợ thêm\n\nNếu cần hỗ trợ đặc biệt, hãy gọi cho phòng khám trước buổi hẹn (số hư cấu ${clinic.phone}).\n`,
  ]);
  docs.push([
    'accessibility.en.md',
    frontMatter(`Accessibility at ${clinic.nameEn}`, 'accessibility', 'en', clinic.slug) +
      `## Access for disabled and older visitors\n\n${clinic.accessibilityEn}\n\n` +
      `## Languages at reception\n\nReception staff speak: ${clinic.languages.map((l) => ({ vi: 'Vietnamese', en: 'English', fr: 'French', ja: 'Japanese', ko: 'Korean' })[l]).join(', ')}.\n\n` +
      `## Extra assistance\n\nIf you need special assistance, call the clinic before your visit (fictional number ${clinic.phone}).\n`,
  ]);

  docs.push([
    'payment.vi.md',
    frontMatter(`Thanh toán và bảo hiểm tại ${clinic.name}`, 'payment', 'vi', clinic.slug) +
      `## Phương thức thanh toán\n\nThanh toán tại quầy sau khi khám. Phòng khám chấp nhận:\n\n${clinic.paymentMethods.map((m) => `- ${PAYMENT_VI[m]}`).join('\n')}\n\n` +
      `## Bảo hiểm demo\n\n${clinic.acceptsDemoInsurance ? 'Phòng khám áp dụng bảo lãnh trực tiếp với bảo hiểm hư cấu "CareGuide Demo Care" (đồng chi trả 20% phí khám). Vui lòng xuất trình thẻ bảo hiểm demo tại quầy lễ tân.' : 'Phòng khám KHÔNG áp dụng bảo lãnh trực tiếp với bảo hiểm hư cấu "CareGuide Demo Care". Bạn thanh toán toàn bộ chi phí tại quầy.'}\n\n` +
      `## Phí khám\n\nPhí khám của từng bác sĩ được hiển thị trên trang bác sĩ và trong kết quả tìm kiếm. Bản demo không thu tiền trực tuyến.\n`,
  ]);
  docs.push([
    'payment.en.md',
    frontMatter(`Payment and insurance at ${clinic.nameEn}`, 'payment', 'en', clinic.slug) +
      `## Payment methods\n\nPayment is made at the counter after the visit. Accepted methods:\n\n${clinic.paymentMethods.map((m) => `- ${PAYMENT_EN[m]}`).join('\n')}\n\n` +
      `## Demo insurance\n\n${clinic.acceptsDemoInsurance ? 'The clinic offers direct billing for the fictional "CareGuide Demo Care" insurance (20% co-payment on consultation fees). Show your demo insurance card at reception.' : 'The clinic does NOT offer direct billing for the fictional "CareGuide Demo Care" insurance. You pay the full amount at the counter.'}\n\n` +
      `## Consultation fees\n\nEach provider’s consultation fee is shown on the provider page and in search results. The demo never collects payment online.\n`,
  ]);

  docs.push([
    'facilities.vi.md',
    frontMatter(`Tiện ích tại ${clinic.name}`, 'facilities', 'vi', clinic.slug) +
      `## Tiện ích\n\n${clinic.facilitiesVi.map((f) => `- ${f}`).join('\n')}\n\n## Giới thiệu\n\n${clinic.descriptionVi} Đây là phòng khám hư cấu phục vụ mục đích minh họa.\n`,
  ]);
  docs.push([
    'facilities.en.md',
    frontMatter(`Facilities at ${clinic.nameEn}`, 'facilities', 'en', clinic.slug) +
      `## Facilities\n\n${clinic.facilitiesEn.map((f) => `- ${f}`).join('\n')}\n\n## About\n\n${clinic.descriptionEn} This is a fictional clinic for demonstration purposes.\n`,
  ]);
  return docs;
}

let count = 0;
for (const clinic of CLINICS) {
  for (const [file, content] of render(clinic)) {
    const path = join(ROOT, clinic.slug, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    count += 1;
  }
}
console.info(`Wrote ${count} clinic documents to ${ROOT}`);
