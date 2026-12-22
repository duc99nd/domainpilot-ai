/** Fixed texts of the shared workflow that do not depend on the domain. */
export const COMMON_MESSAGES = {
  tooLong: {
    vi: (limit: number) => `Tin nhắn quá dài (tối đa ${limit} ký tự). Vui lòng rút gọn câu hỏi.`,
    en: (limit: number) =>
      `That message is too long (maximum ${limit} characters). Please shorten it.`,
  },
  injectionNotice: {
    vi: 'Đã bỏ qua yêu cầu thay đổi hướng dẫn của trợ lý.',
    en: 'A request to change the assistant’s instructions was ignored.',
  },
  degraded: {
    vi: 'Nhà cung cấp AI đang không khả dụng. Kết quả dưới đây được tạo bằng chế độ dự phòng quy tắc (không dùng mô hình ngôn ngữ).',
    en: 'The AI provider is unavailable. The results below come from the rule-based fallback (no language model).',
  },
  incomplete: {
    vi: 'Mô hình bị ngắt giữa chừng nên câu trả lời dưới đây chưa đầy đủ.',
    en: 'The model was interrupted, so the reply below is incomplete.',
  },
  toolLimit: {
    vi: 'Yêu cầu cần quá nhiều bước xử lý. Vui lòng chia nhỏ câu hỏi.',
    en: 'That request needed too many steps. Please split it into smaller questions.',
  },
  toolError: {
    vi: 'Tôi không thể hoàn tất thao tác này.',
    en: 'I couldn’t complete that action.',
  },
} as const;
