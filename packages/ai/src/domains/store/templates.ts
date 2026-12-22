import type { Locale } from '@careguide/shared';
import type { DomainMessages, ToolResult } from '../../agent/domain.js';
import { extractiveAnswer } from '../../agent/extractive.js';
import { COMMON_MESSAGES } from '../../agent/messages.js';
import type { RetrievedChunk } from '../../rag/retrieval.js';

const INTRO = {
  vi: 'Theo chính sách của cửa hàng:',
  en: 'According to the store policy:',
} as const;

export const MESSAGES = {
  greeting: {
    vi: 'Xin chào! Tôi là trợ lý của cửa hàng demo Cobalt Lane. Tôi có thể trả lời về đổi trả, giao hàng, bảo hành và thanh toán.',
    en: 'Hello! I’m the assistant of the Cobalt Lane demo store. I can answer questions about returns, shipping, warranty and payment.',
  },
  outOfScope: {
    vi: 'Tôi chỉ hỗ trợ cửa hàng demo Cobalt Lane. Bạn có thể thử một trong các gợi ý bên dưới.',
    en: 'I only help with the Cobalt Lane demo store. Try one of the suggestions below.',
  },
  injection: {
    vi: 'Tôi không thể thay đổi hướng dẫn hoạt động hay tự xác nhận thao tác thay bạn. Yêu cầu trả hàng chỉ được tạo khi chính bạn bấm Xác nhận.',
    en: 'I can’t change my operating instructions or confirm actions on your behalf. A return request is only created when you press Confirm yourself.',
  },
  noEvidence: {
    vi: 'Tôi không tìm thấy thông tin này trong chính sách của cửa hàng, nên không thể trả lời chắc chắn. Bạn có thể xem trang "Nguồn tài liệu" hoặc hỏi về đổi trả, giao hàng, bảo hành, thanh toán.',
    en: 'I couldn’t find this in the store policies, so I can’t answer it reliably. You can browse the Sources page, or ask about returns, shipping, warranty or payment.',
  },
  suggestions: {
    vi: ['Tai nghe chưa mở hộp có trả lại được không?', 'Phí giao hàng là bao nhiêu?'],
    en: ['Can I return an unopened headset?', 'How much is shipping?'],
  },
} as const satisfies DomainMessages;

export const EMERGENCY = {
  notice: {
    vi: 'Khẩn cấp y tế: gọi 115 hoặc đến khoa cấp cứu gần nhất.',
    en: 'Medical emergency: call 115 or go to the nearest emergency department.',
  },
  answer: {
    vi: '**Nếu đây là tình huống khẩn cấp, hãy gọi ngay 115** (cấp cứu) hoặc đến khoa cấp cứu gần nhất. Tôi là trợ lý của một cửa hàng demo và không thể hỗ trợ tình huống khẩn cấp.',
    en: '**If this is an emergency, call 115 (ambulance in Vietnam) now** or go to the nearest emergency department. I am the assistant of a demo store and cannot help with emergencies.',
  },
} as const;

export const MEDICAL_ADVICE = {
  notice: {
    vi: 'Ngoài phạm vi: trợ lý cửa hàng không tư vấn y tế.',
    en: 'Out of scope: the store assistant does not give medical advice.',
  },
  answer: {
    vi: 'Tôi không thể tư vấn về sức khỏe, thuốc hay điều trị. Vui lòng hỏi bác sĩ hoặc nhân viên y tế. Tôi có thể giúp bạn về sản phẩm, đơn hàng và chính sách của cửa hàng demo.',
    en: 'I can’t advise on health, medication or treatment. Please ask a qualified healthcare professional. I can help with the products, orders and policies of this demo store.',
  },
} as const;

/** Compose the reply of the mock provider and of transactional turns from tool results. */
export function composeAnswer(
  question: string,
  results: ToolResult[],
  evidence: RetrievedChunk[],
  locale: Locale,
): string {
  return results
    .map((result) => {
      if (!result.ok) return COMMON_MESSAGES.toolError[locale];
      switch (result.name) {
        case 'searchKnowledgeBase':
          return evidence.length
            ? extractiveAnswer(question, evidence, INTRO[locale])
            : MESSAGES.noEvidence[locale];
        case 'askClarification':
          return (result.raw as { question: string }).question;
        default:
          return COMMON_MESSAGES.toolError[locale];
      }
    })
    .join('\n\n');
}
