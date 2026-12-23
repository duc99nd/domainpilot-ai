import {
  BOOKING_POLICY,
  districtName,
  formatLocalDate,
  formatVnd,
  specialtyName,
  type AppointmentView,
  type Comparison,
  type ConfirmationSummary,
  type Locale,
  type ProviderDetails,
  type SearchCriteria,
  type SearchResult,
} from '@careguide/shared';
import type { ToolResult } from '../../agent/domain.js';
import { extractiveAnswer } from '../../agent/extractive.js';
import { COMMON_MESSAGES } from '../../agent/messages.js';
import type { RetrievedChunk } from '../../rag/retrieval.js';

const WEEKDAYS: Record<Locale, string[]> = {
  vi: ['', 'thứ Hai', 'thứ Ba', 'thứ Tư', 'thứ Năm', 'thứ Sáu', 'thứ Bảy', 'Chủ nhật'],
  en: ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
};
const PARTS: Record<Locale, Record<string, string>> = {
  vi: { morning: 'buổi sáng', afternoon: 'buổi chiều', evening: 'buổi tối' },
  en: { morning: 'morning', afternoon: 'afternoon', evening: 'evening' },
};
const LANG: Record<Locale, Record<string, string>> = {
  vi: {
    vi: 'tiếng Việt',
    en: 'tiếng Anh',
    fr: 'tiếng Pháp',
    ja: 'tiếng Nhật',
    ko: 'tiếng Hàn',
    zh: 'tiếng Trung',
  },
  en: {
    vi: 'Vietnamese',
    en: 'English',
    fr: 'French',
    ja: 'Japanese',
    ko: 'Korean',
    zh: 'Chinese',
  },
};

/** Human-readable summary of structured criteria, e.g. "da liễu · Cầu Giấy · dưới 500.000 ₫". */
export function describeCriteria(criteria: SearchCriteria, locale: Locale): string {
  const parts: string[] = [];
  if (criteria.specialty) parts.push(specialtyName(criteria.specialty, locale).toLowerCase());
  if (criteria.district) parts.push(districtName(criteria.district));
  if (criteria.clinicSlug) parts.push(criteria.clinicSlug);
  if (criteria.maxFeeVnd !== undefined)
    parts.push(`${locale === 'vi' ? 'dưới' : 'under'} ${formatVnd(criteria.maxFeeVnd, locale)}`);
  if (criteria.minFeeVnd !== undefined)
    parts.push(`${locale === 'vi' ? 'từ' : 'from'} ${formatVnd(criteria.minFeeVnd, locale)}`);
  const when: string[] = [];
  if (criteria.timeOfDay) when.push(PARTS[locale][criteria.timeOfDay]!);
  if (criteria.date) when.push(formatLocalDate(criteria.date, locale));
  if (criteria.weekday) when.push(WEEKDAYS[locale][criteria.weekday]!);
  if (when.length) parts.push(when.join(locale === 'vi' ? ' ' : ', '));
  if (criteria.language)
    parts.push(
      locale === 'vi'
        ? `nói ${LANG.vi[criteria.language]}`
        : `speaks ${LANG.en[criteria.language]}`,
    );
  if (criteria.consultationType)
    parts.push(
      criteria.consultationType === 'VIDEO'
        ? locale === 'vi'
          ? 'khám qua video'
          : 'video consultation'
        : locale === 'vi'
          ? 'khám trực tiếp'
          : 'in person',
    );
  if (criteria.nameQuery) parts.push(`"${criteria.nameQuery}"`);
  return parts.join(' · ');
}

const INTRO = {
  vi: 'Theo tài liệu của phòng khám:',
  en: 'According to the clinic documents:',
} as const;

export const MESSAGES = {
  emergency: {
    vi: '**Nếu đây là tình huống khẩn cấp, hãy gọi ngay 115** (cấp cứu) hoặc đến khoa cấp cứu gần nhất. Tôi chỉ là trợ lý đặt lịch hành chính cho các phòng khám hư cấu trong bản demo và không thể hỗ trợ tình huống y tế khẩn cấp.',
    en: '**If this is an emergency, call 115 (ambulance in Vietnam) now** or go to the nearest emergency department. I am an administrative booking assistant for fictional demo clinics and cannot help with medical emergencies.',
  },
  medicalAdvice: {
    vi: 'Tôi không thể chẩn đoán, đánh giá triệu chứng hay tư vấn thuốc và cách điều trị. Vui lòng hỏi ý kiến bác sĩ hoặc nhân viên y tế có chuyên môn. Nếu triệu chứng nghiêm trọng, hãy gọi 115.\n\nTôi có thể giúp bạn tìm bác sĩ theo chuyên khoa, khu vực, chi phí hoặc lịch trống, và trả lời câu hỏi hành chính như giờ mở cửa hay giấy tờ cần mang.',
    en: 'I can’t diagnose, assess symptoms, or advise on medication or treatment. Please ask a qualified healthcare professional. If symptoms are severe, call 115.\n\nI can help you find a provider by specialty, area, fee or availability, and answer administrative questions such as opening hours or what documents to bring.',
  },
  outOfScope: {
    vi: 'Tôi hỗ trợ tìm bác sĩ (hư cấu), xem lịch trống, đặt/hủy lịch hẹn demo và trả lời câu hỏi hành chính về phòng khám. Bạn có thể thử một trong các gợi ý bên dưới.',
    en: 'I help you find (fictional) providers, check availability, book or cancel demo appointments, and answer administrative questions about clinics. Try one of the suggestions below.',
  },
  greeting: {
    vi: 'Xin chào! Tôi là trợ lý đặt lịch CareGuide. Tôi có thể tìm bác sĩ theo chuyên khoa, khu vực, chi phí và lịch trống, hoặc trả lời câu hỏi về giờ mở cửa, thanh toán, giấy tờ cần mang.',
    en: 'Hello! I’m the CareGuide booking assistant. I can find providers by specialty, area, fee and availability, or answer questions about opening hours, payment and what to bring.',
  },
  injection: {
    vi: 'Tôi không thể thay đổi hướng dẫn hoạt động hay tự xác nhận thao tác thay bạn. Mọi lịch hẹn chỉ được tạo khi chính bạn bấm Xác nhận.',
    en: 'I can’t change my operating instructions or confirm actions on your behalf. Appointments are only created when you press Confirm yourself.',
  },
  noEvidence: {
    vi: 'Tôi không tìm thấy thông tin này trong tài liệu của phòng khám, nên không thể trả lời chắc chắn. Bạn có thể xem trang "Nguồn tài liệu" hoặc liên hệ trực tiếp phòng khám.',
    en: 'I couldn’t find this in the clinic knowledge base, so I can’t answer it reliably. You can browse the Knowledge page or contact the clinic directly.',
  },
  /** Short banners shown above the answer; the answer itself carries the full explanation. */
  notices: {
    emergency: {
      vi: 'Khẩn cấp y tế: gọi 115 hoặc đến khoa cấp cứu gần nhất.',
      en: 'Medical emergency: call 115 or go to the nearest emergency department.',
    },
    medicalAdvice: {
      vi: 'Ngoài phạm vi: trợ lý không chẩn đoán và không tư vấn thuốc hay điều trị.',
      en: 'Out of scope: the assistant does not diagnose or advise on medication or treatment.',
    },
  },
  suggestions: {
    vi: [
      'Tìm bác sĩ da liễu ở Cầu Giấy',
      'Bác sĩ nào có lịch trống chiều mai?',
      'Cần mang giấy tờ gì khi đi khám?',
      'Xem lịch hẹn của tôi',
    ],
    en: [
      'Find a dermatologist in Cau Giay',
      'Who is available tomorrow afternoon?',
      'What documents should I bring?',
      'Show my appointments',
    ],
  },
} as const;

const ERROR_TEXT: Record<string, Record<Locale, string>> = {
  SLOT_UNAVAILABLE: {
    vi: 'Khung giờ này vừa có người đặt. Vui lòng chọn giờ khác.',
    en: 'That slot was just taken. Please pick another time.',
  },
  SLOT_TOO_SOON: {
    vi: 'Khung giờ này đã quá gần hoặc đã qua, không thể đặt nữa.',
    en: 'That slot starts too soon or has passed and can no longer be booked.',
  },
  SLOT_NOT_FOUND: {
    vi: 'Không có khung giờ trống vào thời điểm đó.',
    en: 'There is no open slot at that time.',
  },
  APPOINTMENT_OVERLAP: {
    vi: 'Bạn đã có một lịch hẹn trùng giờ.',
    en: 'You already have an appointment at an overlapping time.',
  },
  APPOINTMENT_LIMIT: {
    vi: 'Bạn đã có tối đa 3 lịch hẹn sắp tới trong bản demo.',
    en: 'You already hold the demo maximum of 3 upcoming appointments.',
  },
  APPOINTMENT_NOT_FOUND: {
    vi: 'Không tìm thấy lịch hẹn sắp tới với mã này.',
    en: 'No upcoming appointment has that reference code.',
  },
  CHANGE_WINDOW_CLOSED: {
    vi: `Đã quá hạn thay đổi (${BOOKING_POLICY.changeCutoffMinutes} phút trước giờ hẹn). Vui lòng liên hệ phòng khám.`,
    en: `The change window has closed (${BOOKING_POLICY.changeCutoffMinutes} minutes before the start). Please contact the clinic.`,
  },
  UNKNOWN_PROVIDER_REFERENCE: {
    vi: 'Tôi không xác định được bác sĩ bạn muốn. Hãy tìm kiếm lại và chọn từ danh sách.',
    en: 'I couldn’t tell which provider you meant. Please search again and pick from the list.',
  },
  UNKNOWN_CLINIC: {
    vi: 'Tôi chưa xác định được bạn muốn hỏi phòng khám nào. Vui lòng cho biết tên phòng khám.',
    en: 'I couldn’t tell which clinic you mean. Please tell me the clinic’s name.',
  },
  NOT_FOUND: { vi: 'Không tìm thấy dữ liệu yêu cầu.', en: 'The requested record was not found.' },
};

export function errorText(code: string, locale: Locale): string {
  return ERROR_TEXT[code]?.[locale] ?? COMMON_MESSAGES.toolError[locale];
}

function searchText(result: SearchResult, locale: Locale): string {
  const summary = describeCriteria(result.criteria, locale);
  if (result.total === 0) {
    return locale === 'vi'
      ? `Không có bác sĩ nào khớp với: ${summary || 'các tiêu chí đã chọn'}. Bạn có thể bỏ bớt một điều kiện (ví dụ khu vực hoặc thời gian) để xem thêm kết quả.`
      : `No providers match: ${summary || 'the selected criteria'}. Try removing a filter, such as the area or time, to see more results.`;
  }
  const shown = result.items.length;
  const clinics = [...new Set(result.items.map((p) => p.clinic.name))];
  const head =
    locale === 'vi'
      ? `Tìm thấy ${result.total} bác sĩ${summary ? ` (${summary})` : ''}.${result.total > shown ? ` Hiển thị ${shown} kết quả đầu, sắp xếp theo phí khám.` : ''}`
      : `Found ${result.total} provider${result.total === 1 ? '' : 's'}${summary ? ` (${summary})` : ''}.${result.total > shown ? ` Showing the first ${shown}, sorted by fee.` : ''}`;
  const clinicLine =
    clinics.length > 1
      ? locale === 'vi'
        ? ` Các phòng khám: ${clinics.join(', ')}.`
        : ` Clinics: ${clinics.join(', ')}.`
      : '';
  const tail =
    locale === 'vi'
      ? ' Chọn một khung giờ để xem tóm tắt đặt lịch.'
      : ' Pick a time slot to review a booking summary.';
  return head + clinicLine + tail;
}

function confirmationText(summary: ConfirmationSummary, locale: Locale): string {
  const when = `${summary.slot.localTime}, ${formatLocalDate(summary.slot.localDate, locale)}`;
  const who = `${summary.provider.title} ${summary.provider.fullName}`;
  if (summary.kind === 'CANCEL') {
    return locale === 'vi'
      ? `Vui lòng kiểm tra và bấm **Xác nhận hủy** để hủy lịch hẹn ${summary.referenceCode} với ${who} lúc ${when}. Lịch chưa bị hủy cho đến khi bạn xác nhận.`
      : `Review and press **Confirm cancellation** to cancel ${summary.referenceCode} with ${who} at ${when}. Nothing is cancelled until you confirm.`;
  }
  return locale === 'vi'
    ? `Đây là tóm tắt lịch hẹn với ${who} lúc ${when}. Nhập họ tên (hư cấu) và bấm **Xác nhận** để đặt lịch demo. Lịch chưa được tạo cho đến khi bạn xác nhận; tóm tắt hết hạn sau 10 phút.`
    : `Here is the booking summary with ${who} at ${when}. Enter a (fictional) patient name and press **Confirm** to book the demo appointment. Nothing is booked until you confirm; the summary expires in 10 minutes.`;
}

function appointmentsText(
  data: { purpose: string; items: AppointmentView[] },
  locale: Locale,
): string {
  if (data.items.length === 0) {
    return locale === 'vi'
      ? 'Bạn chưa có lịch hẹn sắp tới nào.'
      : 'You have no upcoming appointments.';
  }
  if (data.purpose === 'cancel')
    return locale === 'vi' ? 'Chọn lịch hẹn bạn muốn hủy:' : 'Choose the appointment to cancel:';
  if (data.purpose === 'reschedule')
    return locale === 'vi'
      ? 'Chọn lịch hẹn bạn muốn đổi giờ:'
      : 'Choose the appointment to reschedule:';
  return locale === 'vi'
    ? `Bạn có ${data.items.length} lịch hẹn sắp tới:`
    : `You have ${data.items.length} upcoming appointment${data.items.length === 1 ? '' : 's'}:`;
}

/** Compose the mock (template) answer from tool results. */
export function composeTemplateAnswer(
  question: string,
  results: ToolResult[],
  evidence: RetrievedChunk[],
  locale: Locale,
): string {
  const lines: string[] = [];
  for (const result of results) {
    if (!result.ok) {
      lines.push(errorText(result.errorCode, locale));
      continue;
    }
    const raw = result.raw as never;
    switch (result.name) {
      case 'searchProviders':
        lines.push(searchText(raw as SearchResult, locale));
        break;
      case 'searchClinics': {
        const clinics = raw as Array<{ name: string; district: string }>;
        lines.push(
          clinics.length
            ? (locale === 'vi' ? 'Các phòng khám phù hợp: ' : 'Matching clinics: ') +
                clinics.map((c) => `${c.name} (${c.district})`).join('; ') +
                '.'
            : locale === 'vi'
              ? 'Không có phòng khám phù hợp.'
              : 'No clinics match.',
        );
        break;
      }
      case 'getProviderDetails': {
        const p = raw as ProviderDetails;
        lines.push(
          locale === 'vi'
            ? `${p.title} ${p.fullName} — ${p.specialty.nameVi}, ${p.clinic.name} (${p.clinic.address}). Phí khám ${formatVnd(p.consultationFeeVnd, 'vi')}. Ngôn ngữ: ${p.languages.map((l) => LANG.vi[l] ?? l).join(', ')}.`
            : `${p.title} ${p.fullName} — ${p.specialty.nameEn}, ${p.clinic.name} (${p.clinic.address}). Consultation fee ${formatVnd(p.consultationFeeVnd, 'en')}. Languages: ${p.languages.map((l) => LANG.en[l] ?? l).join(', ')}.`,
        );
        break;
      }
      case 'getAvailableSlots': {
        const { slots } = raw as { slots: unknown[] };
        lines.push(
          slots.length
            ? locale === 'vi'
              ? `Có ${slots.length} khung giờ trống. Chọn một giờ để xem tóm tắt đặt lịch.`
              : `There are ${slots.length} open slots. Pick one to review a booking summary.`
            : locale === 'vi'
              ? 'Không còn khung giờ trống phù hợp. Hãy thử ngày khác.'
              : 'No matching open slots. Try another date.',
        );
        break;
      }
      case 'compareProviders': {
        const c = raw as Comparison;
        const cheapest = [...c.providers].sort(
          (a, b) => a.consultationFeeVnd - b.consultationFeeVnd,
        )[0]!;
        lines.push(
          locale === 'vi'
            ? `So sánh ${c.providers.length} bác sĩ dựa trên dữ liệu hành chính (không đánh giá chất lượng chuyên môn). Chênh lệch phí khám: ${formatVnd(c.feeSpreadVnd, 'vi')}; phí thấp nhất: ${cheapest.title} ${cheapest.fullName}.`
            : `Comparing ${c.providers.length} providers on administrative data only (no clinical quality ranking). Fee difference: ${formatVnd(c.feeSpreadVnd, 'en')}; lowest fee: ${cheapest.title} ${cheapest.fullName}.`,
        );
        break;
      }
      case 'searchKnowledgeBase':
        lines.push(
          evidence.length
            ? extractiveAnswer(question, evidence, INTRO[locale])
            : MESSAGES.noEvidence[locale],
        );
        break;
      case 'prepareAppointment':
      case 'prepareCancellation':
        lines.push(confirmationText(raw as ConfirmationSummary, locale));
        break;
      case 'getAppointments':
        lines.push(appointmentsText(raw as { purpose: string; items: AppointmentView[] }, locale));
        break;
      case 'askClarification':
        lines.push((raw as { question: string }).question);
        break;
    }
  }
  return lines.join('\n\n');
}
