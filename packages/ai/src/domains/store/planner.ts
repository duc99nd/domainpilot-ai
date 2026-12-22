import type { ChatAction, Locale, ProductCriteria } from '@careguide/shared';
import type { RulePlan, ToolCall } from '../../agent/domain.js';
import { toolCall as call } from '../../agent/tool-runtime.js';
import { understand, type StoreUnderstanding, type StoreVocabulary } from './nlu.js';
import type { StoreState } from './state.js';

const ASK = {
  compare: {
    vi: 'Bạn muốn so sánh những sản phẩm nào? Bạn có thể nói "so sánh hai cái đầu tiên".',
    en: 'Which products should I compare? You can say "compare the first two".',
  },
  stock: {
    vi: 'Bạn muốn kiểm tra tồn kho của sản phẩm nào?',
    en: 'Which product should I check the stock of?',
  },
  category: {
    vi: 'Cửa hàng demo có tai nghe, tai nghe nhét tai, sạc dự phòng, cáp sạc và bộ chia USB-C. Bạn cần loại nào?',
    en: 'The demo store has headphones, earbuds, power banks, charging cables and USB-C hubs. Which are you looking for?',
  },
} as const;

const SUGGEST = {
  vi: ['Tai nghe không dây dưới 2 triệu', 'Tai nghe có chống ồn', 'Sạc dự phòng'],
  en: ['Wireless headphones under 2,000,000 VND', 'Noise-cancelling headphones', 'Power banks'],
} as const;

const ask = (locale: Locale, key: keyof typeof ASK, suggest = true) =>
  call('askClarification', {
    question: ASK[key][locale],
    suggestions: suggest ? [...SUGGEST[locale]] : [],
  });

/** Rule-based planning, used by the mock provider and when a language model fails. */
export function planWithRules(
  text: string,
  language: Locale,
  state: StoreState,
  vocabulary: StoreVocabulary,
): RulePlan {
  const u = understand(text, state, vocabulary);
  const plan = (...calls: ToolCall[]): RulePlan => ({ intent: u.intent, calls });
  switch (u.intent) {
    case 'greeting':
    case 'out_of_scope':
      return plan();
    case 'product_search':
      return plan(searchCall(u, state, vocabulary) ?? ask(language, 'category'));
    case 'product_comparison': {
      const ids = productsMeant(u, state);
      return plan(
        ids.length >= 2
          ? call('compareProducts', { productIds: ids.slice(0, 4) })
          : ask(language, 'compare', state.lastProductIds.length === 0),
      );
    }
    case 'stock_check': {
      const describesNewSearch = Object.keys(u.criteria).length > 1 && !u.pointsToProducts;
      if (describesNewSearch && u.named.length === 0)
        return plan(call('searchProducts', u.criteria));
      const ids = productsMeant(u, state);
      return plan(
        ids.length > 0
          ? call('checkInventory', { productIds: ids.slice(0, 4) })
          : ask(language, 'stock'),
      );
    }
    case 'order_status': {
      const { reference } = orderMeant(u, state, vocabulary);
      return plan(
        reference ? call('getOrderStatus', { reference }) : call('getOrders', { purpose: 'track' }),
      );
    }
    case 'return_request': {
      const { reference, productId } = orderMeant(u, state, vocabulary);
      return plan(
        reference
          ? call('prepareReturn', { reference, ...(productId ? { productId } : {}) })
          : call('getOrders', { purpose: 'return' }),
      );
    }
    default:
      return {
        intent: 'knowledge_question',
        calls: [call('searchKnowledgeBase', { query: text.trim().slice(0, 300), language })],
      };
  }
}

function searchCall(
  u: StoreUnderstanding,
  state: StoreState,
  { products }: StoreVocabulary,
): ToolCall | null {
  const named = products.find((p) => p.id === u.named[0]);
  if (named) return call('searchProducts', { name: named.name });
  const criteria: ProductCriteria = u.refines
    ? { ...state.lastCriteria, ...u.criteria }
    : u.criteria;
  // "What do you sell?" lists everything; "do you sell laptops?" needs a question back.
  return Object.keys(criteria).length > 0 || u.catalogue ? call('searchProducts', criteria) : null;
}

/** Named products, or positions in the list on screen, or the products under discussion. */
function productsMeant(u: StoreUnderstanding, state: StoreState): string[] {
  if (u.named.length > 0) return u.named;
  if (u.positions.length > 0)
    return u.positions
      .map((n) => state.lastProductIds[n - 1])
      .filter((id): id is string => id !== undefined);
  if (state.selectedProductIds.length > 0) return state.selectedProductIds;
  // More than a handful is not a selection: ask instead of guessing.
  return state.lastProductIds.length <= (u.intent === 'product_comparison' ? 2 : 4)
    ? state.lastProductIds
    : [];
}

function orderMeant(
  u: StoreUnderstanding,
  state: StoreState,
  { products }: StoreVocabulary,
): { reference?: string; productId?: string } {
  const mentions = (id: string) =>
    u.named.length > 0
      ? u.named.includes(id)
      : u.criteria.category !== undefined &&
        products.find((p) => p.id === id)?.category === u.criteria.category;
  const itemOf = (reference: string) => {
    const items = state.lastOrders.find((o) => o.reference === reference)?.productIds ?? [];
    const matching = items.filter(mentions);
    return matching.length === 1 ? { reference, productId: matching[0]! } : { reference };
  };
  if (u.orderReference) return itemOf(u.orderReference);
  const position = u.positions[0];
  if (position !== undefined) {
    const order = state.lastOrders[position - 1];
    return order ? itemOf(order.reference) : {};
  }
  const containing = state.lastOrders.filter((o) => o.productIds.some(mentions));
  // "The cable" may be an item of the order under discussion or point to another one.
  const inSelected = containing.find((o) => o.reference === state.selectedOrder);
  if (inSelected) return itemOf(inSelected.reference);
  if (containing.length === 1) return itemOf(containing[0]!.reference);
  if (state.selectedOrder && (u.pointsToOrder || containing.length === 0))
    return { reference: state.selectedOrder };
  return {};
}

/** Map a button click to a tool call. */
export function planFromAction(action: ChatAction): ToolCall[] | null {
  switch (action.type) {
    case 'compare_products':
      return [call('compareProducts', { productIds: action.productIds })];
    case 'track_order':
      return [call('getOrderStatus', { reference: action.reference })];
    case 'return_order':
      return [
        call('prepareReturn', {
          reference: action.reference,
          ...(action.productId ? { productId: action.productId } : {}),
        }),
      ];
    default:
      return null;
  }
}
