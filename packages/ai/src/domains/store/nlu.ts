/**
 * Rule-based understanding of store questions in English and Vietnamese. Like its
 * healthcare counterpart it matches phrases from a fixed vocabulary: it powers the
 * mock provider and the fallback, and is not a language model.
 */
import {
  normalizeText,
  type Intent,
  type ProductCategory,
  type ProductCriteria,
} from '@careguide/shared';
import { isOffTopicTask } from '../../agent/safety.js';
import { anyPhrase, extractPriceRange, hasPhrase, saysPhrase } from '../../agent/text-match.js';
import type { StoreState } from './state.js';

export interface StoreVocabulary {
  products: ReadonlyArray<{ id: string; name: string; category: ProductCategory }>;
}

/** Words that also reveal the language of a message to a shop. */
export const LANGUAGE_MARKERS = {
  vi: ['hang', 'don hang', 'tai nghe', 'giao', 'tra', 'mua', 'gia', 'so sanh', 'cai', 'san pham'],
  en: ['order', 'return', 'headphones', 'headset', 'shipping', 'do you', 'price', 'one', 'only'],
} as const;

const GREETING = ['xin chao', 'chao', 'hello', 'hi', 'hey', 'cam on', 'thank you', 'thanks'];

/** Earbuds first: "tai nghe nhét tai" also contains the word for headphones. */
const CATEGORY_TERMS: ReadonlyArray<[ProductCategory, readonly string[]]> = [
  [
    'earbuds',
    ['earbuds', 'earbud', 'earphones', 'in ear', 'buds', 'tai nghe nhét tai', 'nhét tai'],
  ],
  ['headphones', ['headphones', 'headphone', 'headset', 'headsets', 'tai nghe']],
  ['power-bank', ['power bank', 'power banks', 'sạc dự phòng', 'pin dự phòng']],
  ['cable', ['cable', 'cables', 'cáp', 'dây sạc']],
  ['hub', ['hub', 'hubs', 'dock', 'bộ chia']],
];

export function extractCategory(text: string): ProductCategory | undefined {
  return CATEGORY_TERMS.find(([, terms]) => terms.some((t) => saysPhrase(text, t)))?.[0];
}

const says = (text: string, phrases: readonly string[]) => phrases.some((p) => saysPhrase(text, p));

export function extractCriteria(text: string): ProductCriteria {
  const folded = fold(text);
  const category = extractCategory(text);
  const { min, max } = extractPriceRange(folded);
  const criteria: ProductCriteria = {};
  if (category) criteria.category = category;
  if (says(text, ['wireless', 'bluetooth', 'không dây'])) criteria.wireless = true;
  else if (says(text, ['wired', 'có dây'])) criteria.wireless = false;
  if (
    says(text, ['without noise cancelling', 'without anc', 'không chống ồn', 'không có chống ồn'])
  )
    criteria.noiseCancelling = false;
  else if (
    says(text, ['noise cancelling', 'noise canceling', 'noise cancellation', 'anc', 'chống ồn'])
  )
    criteria.noiseCancelling = true;
  if (max !== undefined) criteria.maxPriceVnd = max;
  if (min !== undefined) criteria.minPriceVnd = min;
  if (asksAboutStock(text)) criteria.inStock = true;
  return criteria;
}

const STOCK = [
  'in stock',
  'available',
  'sold out',
  'out of stock',
  'còn hàng',
  'hết hàng',
  'có sẵn',
];
const asksAboutStock = (text: string) => says(text, STOCK);

/** Hyphens separate words here ("noise-cancelling", "two-year"). */
export const fold = (text: string) => normalizeText(text).replace(/-/g, ' ');

/** First words of a name that are ordinary words and must not stand for the product. */
const ORDINARY_WORDS = new Set(['link', 'dock']);

/** Products named in the text. "Drift Pro" is not also a mention of "Drift". */
export function productsNamed(text: string, { products }: StoreVocabulary): string[] {
  let rest = fold(text);
  const found: Array<{ id: string; at: number }> = [];
  const firstWords = products.map((p) => fold(p.name).split(' ')[0]!);
  const names = products.flatMap(({ id, name }, i) => {
    const alias = firstWords[i]!;
    const unique = firstWords.filter((w) => w === alias).length === 1;
    return [
      { id, name: fold(name) },
      ...(unique && !ORDINARY_WORDS.has(alias) ? [{ id, name: alias }] : []),
    ];
  });
  for (const { id, name } of names.sort((a, b) => b.name.length - a.name.length)) {
    if (!hasPhrase(rest, name)) continue;
    const at = rest.search(new RegExp(`(^|[^a-z0-9])${name}([^a-z0-9]|$)`));
    if (!found.some((f) => f.id === id)) found.push({ id, at });
    // Blank out the match but keep the positions, so that the user's order is preserved.
    rest = rest.replaceAll(name, '#'.repeat(name.length));
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.id);
}

const ORDINALS: ReadonlyArray<[number, RegExp]> = [
  [1, /\b(first|1st|dau tien|thu nhat|so 1)\b/],
  [2, /\b(second|2nd|thu hai|thu 2|so 2)\b/],
  [3, /\b(third|3rd|thu ba|thu 3|so 3)\b/],
  [4, /\b(fourth|4th|thu tu|thu 4|so 4)\b/],
];
const COUNT: Record<string, number> = { two: 2, hai: 2, '2': 2, three: 3, ba: 3, '3': 3 };

/** 1-based positions in the list on screen: "the first two", "cái thứ hai". */
export function referencedPositions(folded: string): number[] {
  const count =
    /\b(?:first|top|these|those) (two|three|2|3)\b/.exec(folded) ??
    /\b(hai|ba|2|3)(?: (?:cai|san pham|mau|chiec|tai nghe|don|don hang))? (?:dau tien|dau|nay|do)\b/.exec(
      folded,
    );
  if (count) return Array.from({ length: COUNT[count[1]!]! }, (_, i) => i + 1);
  if (anyPhrase(folded, ['both', 'ca hai'])) return [1, 2];
  return ORDINALS.filter(([, pattern]) => pattern.test(folded)).map(([n]) => n);
}

/** Anything that looks like an order reference, valid or not, so that it can be looked up. */
export function orderReference(text: string): string | undefined {
  const match = /\bOD[-\s]?([A-Z0-9]{4,12})\b/i.exec(text);
  return match && /\d|-/.test(match[0]) ? `OD-${match[1]!.toUpperCase()}` : undefined;
}

const RETURN = [
  'return',
  'returning',
  'send back',
  'send it back',
  'tra hang',
  'tra lai',
  'tra don',
  'tra san pham',
  'doi tra',
];
const REQUEST = [
  'i want',
  'i d like',
  'i would like',
  'i need',
  'please',
  'help me',
  'start a return',
  'request a return',
  'create a return',
  'toi muon',
  'minh muon',
  'em muon',
  'cho toi',
  'giup toi',
  'giup minh',
  'toi can',
];
const THIS_ORDER = [
  'this order',
  'that order',
  'the order',
  'my order',
  'this item',
  'return it',
  'return this',
  'track it',
  'don nay',
  'don hang nay',
  'don do',
  'don hang do',
  'don cua toi',
  'don hang cua toi',
  'san pham nay',
  'mon nay',
];
const ORDER_STATUS = [
  'my order',
  'my orders',
  'my parcel',
  'my package',
  'my delivery',
  'order status',
  'status of',
  'where is',
  'where s my',
  'track',
  'tracking',
  'cac don hang',
  'don hang cua toi',
  'don cua toi',
  'don cua minh',
  'don hang cua minh',
  'don hang dau',
  'don hang dang o dau',
  'don hang nay dang o dau',
  'theo doi don',
  'kiem tra don',
  'tinh trang don',
  'trang thai don',
  'xem don',
  'kien hang',
];
/** "Can I get a refund for my order?" names an order but asks about a rule. */
const NOT_ABOUT_STATUS = [
  'policy',
  'policies',
  'chinh sach',
  'refund',
  'hoan tien',
  'warranty',
  'bao hanh',
  'pay',
  'payment',
  'thanh toan',
];
const POLICY = [
  'policy',
  'policies',
  'chinh sach',
  'quy dinh',
  'warranty',
  'bao hanh',
  'shipping',
  'delivery',
  'deliver',
  'ship',
  'giao hang',
  'phi giao',
  'van chuyen',
  'payment',
  'pay',
  'thanh toan',
  'tra gop',
  'cash',
  'tien mat',
  'credit card',
  'the tin dung',
  'refund',
  'refunds',
  'hoan tien',
  'unopened',
  'opened',
  'chua mo',
  'da mo',
  'seal',
  'niem phong',
  'damaged',
  'broken',
  'gift',
  ...RETURN,
];
/** "Can I …?", "How long …?", "… được không?": asks about a rule instead of an action. */
const QUESTION =
  /^(can|could|may|how|what|when|is|are|do|does|which)\b|\b(duoc khong|co the .* khong|the nao|bao lau|bao nhieu|la gi|khong)$/;
const COMPARE = [
  'compare',
  'comparison',
  'difference',
  'differences',
  'versus',
  'vs',
  'so sanh',
  'khac nhau',
];
const WHICH_ONE =
  /\b(which (one|ones|of)|what about|are they|is it|is the|cai nao|mau nao|chiec nao|san pham nao|con khong|chung con|no con|hai cai|hai mau)\b/;
const CATALOGUE = [
  'products',
  'what do you sell',
  'catalogue',
  'catalog',
  'san pham',
  'ban nhung gi',
  'ban gi',
  'mat hang',
];
const SHOPPING = [
  'do you sell',
  'do you have',
  'looking for',
  'buy',
  'co ban',
  'muon mua',
  'can mua',
  'tim mua',
];

export interface StoreUnderstanding {
  intent: Intent;
  criteria: ProductCriteria;
  /** Products named in the text. */
  named: string[];
  positions: number[];
  orderReference: string | undefined;
  /** "this order", "it": the order the conversation is about. */
  pointsToOrder: boolean;
  /** "which one", "are they": the products already on screen. */
  pointsToProducts: boolean;
  /** The message only narrows the previous product search. */
  refines: boolean;
  /** Asks for the whole range. */
  catalogue: boolean;
}

/** Requests for the other demo. The store has no such tool and no such document. */
const HEALTH_SERVICES = [
  'bác sĩ',
  'nha sĩ',
  'phòng khám',
  'bệnh viện',
  'khám bệnh',
  'đặt lịch khám',
  'doctor',
  'dentist',
  'clinic',
  'hospital',
  'specialist',
];
export function understand(
  text: string,
  state: StoreState,
  vocabulary: StoreVocabulary,
): StoreUnderstanding {
  const folded = fold(text);
  const says = (phrases: readonly string[]) => anyPhrase(folded, phrases);
  const criteria = extractCriteria(text);
  const named = productsNamed(text, vocabulary);
  const positions = referencedPositions(folded);
  const reference = orderReference(text);
  const pointsToOrder = says(THIS_ORDER);
  const question = QUESTION.test(folded.replace(/[?.!\s]+$/, ''));
  const policy = says(POLICY);
  const hasCriteria = Object.keys(criteria).length > 0;
  const result = (intent: Intent, refines = false): StoreUnderstanding => ({
    intent,
    criteria,
    named,
    positions,
    orderReference: reference,
    pointsToOrder,
    pointsToProducts: positions.length > 0 || WHICH_ONE.test(folded),
    refines,
    catalogue: says(CATALOGUE),
  });

  if (isOffTopicTask(folded) || anyPhrase(folded, HEALTH_SERVICES)) return result('out_of_scope');
  if (says(GREETING) && folded.split(' ').length <= 4) return result('greeting');

  if (says(RETURN) && !says(['policy', 'policies', 'chinh sach', 'quy dinh'])) {
    const request = says(REQUEST) && !question;
    if (reference || pointsToOrder || request) return result('return_request');
  }
  if (reference)
    return result(state.lastIntent === 'return_request' ? 'return_request' : 'order_status');
  if (says(COMPARE) && !policy) return result('product_comparison');
  if (says(ORDER_STATUS) && !says(NOT_ABOUT_STATUS)) return result('order_status');

  // A short answer to "Which order?" or "Which item?".
  const choosesOrder =
    (state.lastIntent === 'order_status' || state.lastIntent === 'return_request') &&
    state.lastOrders.length > 0 &&
    !policy &&
    !asksAboutStock(text) &&
    folded.split(' ').length <= 8 &&
    (positions.length > 0 || named.length > 0 || criteria.category !== undefined);
  if (choosesOrder) return result(state.lastIntent!);

  if (asksAboutStock(text) && !policy) return result('stock_check');
  if (policy) return result('knowledge_question');
  if (hasCriteria || named.length > 0 || says(CATALOGUE))
    return result(
      'product_search',
      hasCriteria && !criteria.category && named.length === 0 && state.lastCriteria !== null,
    );
  if (says(SHOPPING)) return result('product_search');
  return result('knowledge_question');
}
