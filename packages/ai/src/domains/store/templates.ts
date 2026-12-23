import {
  STORE_POLICY,
  formatLocalDate,
  formatVnd,
  toLocalDate,
  type Availability,
  type Locale,
  type Order,
  type OrderList,
  type Product,
  type ProductCategory,
  type ProductComparison,
  type ProductCriteria,
  type ProductList,
  type Stock,
} from '@careguide/shared';
import type { DomainMessages, ToolResult } from '../../agent/domain.js';
import { extractiveAnswer } from '../../agent/extractive.js';
import { COMMON_MESSAGES } from '../../agent/messages.js';
import type { RetrievedChunk } from '../../rag/retrieval.js';
import type { PreparedReturn } from './tools.js';

const INTRO = {
  vi: 'Theo chính sách của cửa hàng:',
  en: 'According to the store policy:',
} as const;

export const MESSAGES = {
  greeting: {
    vi: 'Xin chào! Tôi là trợ lý của cửa hàng demo Cobalt Lane. Tôi có thể tìm và so sánh sản phẩm, kiểm tra đơn hàng, chuẩn bị yêu cầu trả hàng và trả lời về chính sách cửa hàng.',
    en: 'Hello! I’m the assistant of the Cobalt Lane demo store. I can find and compare products, check your orders, prepare a return and answer questions about the store policies.',
  },
  outOfScope: {
    vi: 'Tôi chỉ hỗ trợ cửa hàng demo Cobalt Lane. Để tìm bác sĩ hoặc đặt lịch khám, hãy chọn Healthcare ở đầu trang. Bạn có thể thử một trong các gợi ý bên dưới.',
    en: 'I only help with the Cobalt Lane demo store. To find a doctor or book a visit, choose Healthcare at the top of the page. Try one of the suggestions below.',
  },
  injection: {
    vi: 'Tôi không thể thay đổi hướng dẫn hoạt động hay tự xác nhận thao tác thay bạn. Yêu cầu trả hàng chỉ được tạo khi chính bạn bấm Xác nhận.',
    en: 'I can’t change my operating instructions or confirm actions on your behalf. A return request is only created when you press Confirm yourself.',
  },
  noEvidence: {
    vi: 'Tôi không tìm thấy thông tin này trong chính sách của cửa hàng, nên không thể trả lời chắc chắn. Bạn có thể xem trang "Nguồn tài liệu" hoặc hỏi về đổi trả, giao hàng, bảo hành, thanh toán.',
    en: 'I couldn’t find this in the store policies, so I can’t answer it reliably. You can browse the Knowledge page, or ask about returns, shipping, warranty or payment.',
  },
  suggestions: {
    vi: [
      'Tìm tai nghe không dây dưới 2 triệu',
      'Tai nghe chưa mở hộp có trả lại được không?',
      'Đơn hàng của tôi đang ở đâu?',
    ],
    en: [
      'Show me wireless headphones under 2,000,000 VND',
      'Can I return an unopened headset?',
      'Where is my order?',
    ],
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

const CATEGORY: Record<ProductCategory, { vi: string; en: string }> = {
  headphones: { vi: 'tai nghe', en: 'headphones' },
  earbuds: { vi: 'tai nghe nhét tai', en: 'earbuds' },
  'power-bank': { vi: 'sạc dự phòng', en: 'power banks' },
  cable: { vi: 'cáp sạc', en: 'cables' },
  hub: { vi: 'bộ chia USB-C', en: 'USB-C hubs' },
};

/** The filters that were really applied, so that a kept price limit is visible. */
export function describeCriteria(c: ProductCriteria, locale: Locale): string {
  const vi = locale === 'vi';
  const parts: string[] = [];
  if (c.name) parts.push(`“${c.name}”`);
  if (c.category) parts.push(CATEGORY[c.category][locale]);
  if (c.wireless !== undefined)
    parts.push(c.wireless ? (vi ? 'không dây' : 'wireless') : vi ? 'có dây' : 'wired');
  if (c.noiseCancelling !== undefined)
    parts.push(
      c.noiseCancelling
        ? vi
          ? 'có chống ồn'
          : 'noise cancelling'
        : vi
          ? 'không chống ồn'
          : 'without noise cancelling',
    );
  if (c.minPriceVnd !== undefined)
    parts.push(`${vi ? 'từ' : 'from'} ${formatVnd(c.minPriceVnd, locale)}`);
  if (c.maxPriceVnd !== undefined)
    parts.push(`${vi ? 'tối đa' : 'up to'} ${formatVnd(c.maxPriceVnd, locale)}`);
  if (c.inStock) parts.push(vi ? 'còn hàng' : 'in stock');
  return parts.join(' · ');
}

function products({ criteria, total, items }: ProductList, locale: Locale): string {
  const filters = describeCriteria(criteria, locale);
  const suffix = filters ? ` (${filters})` : '';
  if (total === 0)
    return locale === 'vi'
      ? `Tôi không tìm thấy sản phẩm nào phù hợp${suffix}. Bạn có thể nới giá hoặc bỏ bớt điều kiện.`
      : `I found no matching product${suffix}. You could raise the price limit or drop a filter.`;
  const names = items.map((p, i) => `${i + 1}. ${p.name}: ${formatVnd(p.priceVnd, locale)}`);
  return locale === 'vi'
    ? `Tìm thấy ${total} sản phẩm${suffix}, giá tăng dần:\n${names.join('\n')}`
    : `Found ${total} ${total === 1 ? 'product' : 'products'}${suffix}, lowest price first:\n${names.join('\n')}`;
}

function comparison({ products: items, priceSpreadVnd }: ProductComparison, locale: Locale) {
  const vi = locale === 'vi';
  const yes = (p: Product) => p.noiseCancelling === true;
  const cheapest = items.reduce((a, b) => (b.priceVnd < a.priceVnd ? b : a));
  const lines = [
    priceSpreadVnd === 0
      ? vi
        ? 'Các sản phẩm có cùng giá.'
        : 'They cost the same.'
      : vi
        ? `${cheapest.name} rẻ nhất, thấp hơn sản phẩm đắt nhất ${formatVnd(priceSpreadVnd, locale)}.`
        : `${cheapest.name} costs the least, ${formatVnd(priceSpreadVnd, locale)} below the most expensive one.`,
  ];
  const withBattery = items.filter((p) => p.batteryHours !== null);
  if (withBattery.length > 1) {
    const best = withBattery.reduce((a, b) => (b.batteryHours! > a.batteryHours! ? b : a));
    if (withBattery.some((p) => p.batteryHours !== best.batteryHours))
      lines.push(
        vi
          ? `${best.name} có pin lâu nhất: ${best.batteryHours} giờ.`
          : `${best.name} has the longest battery life: ${best.batteryHours} hours.`,
      );
  }
  if (items.some(yes) && !items.every(yes)) {
    const names = items
      .filter(yes)
      .map((p) => p.name)
      .join(', ');
    lines.push(vi ? `Có chống ồn chủ động: ${names}.` : `With active noise cancelling: ${names}.`);
  }
  return lines.join(' ');
}

const STOCK_LINE: Record<
  Availability,
  (name: string, stock: number | null, vi: boolean) => string
> = {
  in_stock: (name, stock, vi) =>
    vi ? `${name}: còn hàng (${stock}).` : `${name}: in stock (${stock}).`,
  low_stock: (name, stock, vi) =>
    vi ? `${name}: sắp hết hàng (còn ${stock}).` : `${name}: low stock (${stock} left).`,
  out_of_stock: (name, _stock, vi) => (vi ? `${name}: hết hàng.` : `${name}: out of stock.`),
  unknown: (name, _stock, vi) =>
    vi
      ? `${name}: chưa có dữ liệu tồn kho, nên tôi không thể khẳng định còn hàng hay không.`
      : `${name}: there is no stock record, so I can’t say whether it is available.`,
};

const stock = ({ items }: Stock, locale: Locale) =>
  items.map((i) => STOCK_LINE[i.availability](i.name, i.stock, locale === 'vi')).join('\n');

const day = (instant: string, locale: Locale) =>
  formatLocalDate(toLocalDate(new Date(instant)), locale);

function orderStatus(order: Order | null, locale: Locale): string {
  const vi = locale === 'vi';
  if (!order)
    return vi
      ? 'Tôi không tìm thấy đơn hàng đó trong phiên demo này. Hãy kiểm tra lại mã, hoặc hỏi "đơn hàng của tôi" để xem danh sách.'
      : 'I couldn’t find that order in this demo session. Check the reference, or ask for “my orders” to see the list.';
  const { reference, estimatedDelivery } = order;
  switch (order.status) {
    case 'PROCESSING':
      return vi ? `Đơn ${reference} đang được đóng gói.` : `Order ${reference} is being packed.`;
    case 'SHIPPED':
      return vi
        ? `Đơn ${reference} đang trên đường giao. ${order.lastUpdateVi}${estimatedDelivery ? ` Dự kiến giao: ${formatLocalDate(estimatedDelivery, locale)}.` : ''}`
        : `Order ${reference} is on its way. ${order.lastUpdateEn}${estimatedDelivery ? ` Estimated delivery: ${formatLocalDate(estimatedDelivery, locale)}.` : ''}`;
    case 'DELIVERED':
      return vi
        ? `Đơn ${reference} đã được giao vào ${day(order.deliveredAt!, locale)}.`
        : `Order ${reference} was delivered on ${day(order.deliveredAt!, locale)}.`;
  }
}

function orderList({ purpose, items }: OrderList, locale: Locale): string {
  const vi = locale === 'vi';
  if (items.length === 0)
    return vi ? 'Phiên demo này chưa có đơn hàng.' : 'This demo session has no orders.';
  const intro = vi
    ? `Phiên demo này có ${items.length} đơn hàng.`
    : `This demo session has ${items.length} orders.`;
  if (purpose === 'track')
    return `${intro} ${vi ? 'Bạn muốn theo dõi đơn nào?' : 'Which one would you like to track?'}`;
  if (purpose === 'return')
    return `${intro} ${vi ? 'Bạn muốn trả hàng của đơn nào?' : 'Which one would you like to return?'}`;
  return intro;
}

function preparedReturn(result: PreparedReturn, locale: Locale): string {
  const vi = locale === 'vi';
  switch (result.outcome) {
    case 'prepared':
      return vi
        ? 'Sản phẩm còn trong thời hạn trả hàng. Hãy kiểm tra thông tin bên trên và nhấn Xác nhận. Chưa có gì được tạo cho tới lúc đó.'
        : 'The item is within the return window. Check the details above and press Confirm. Nothing is created until you do.';
    case 'not_found':
      return orderStatus(null, locale);
    case 'choose_item':
      return vi
        ? `Đơn ${result.order.reference} có nhiều sản phẩm có thể trả. Bạn muốn trả sản phẩm nào?`
        : `Order ${result.order.reference} has more than one item that can be returned. Which item would you like to return?`;
    case 'not_delivered':
      return vi
        ? `Đơn ${result.order.reference} chưa được giao, nên chưa thể trả hàng.`
        : `Order ${result.order.reference} has not been delivered yet, so it cannot be returned now.`;
    case 'window_closed':
      return vi
        ? `Đơn ${result.order.reference} đã quá hạn trả hàng. Hạn cuối là ${formatLocalDate(result.order.returnBy!, locale)}, ${STORE_POLICY.returnWindowDays} ngày sau khi giao.`
        : `Order ${result.order.reference} can no longer be returned. The last day was ${formatLocalDate(result.order.returnBy!, locale)}, ${STORE_POLICY.returnWindowDays} days after delivery.`;
    case 'already_requested': {
      const references = result.order.items.flatMap((i) => i.returnReference ?? []).join(', ');
      return vi
        ? `Đơn ${result.order.reference} đã có yêu cầu trả hàng: ${references}.`
        : `Order ${result.order.reference} already has a return request: ${references}.`;
    }
  }
}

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
        case 'searchProducts':
          return products(result.raw as ProductList, locale);
        case 'compareProducts':
          return comparison(result.raw as ProductComparison, locale);
        case 'checkInventory':
          return stock(result.raw as Stock, locale);
        case 'getOrders':
          return orderList(result.raw as OrderList, locale);
        case 'getOrderStatus':
          return orderStatus(result.raw as Order | null, locale);
        case 'prepareReturn':
          return preparedReturn(result.raw as PreparedReturn, locale);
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
