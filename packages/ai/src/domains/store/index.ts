import type { Database } from '@careguide/database';
import {
  OrderListSchema,
  OrderSchema,
  ProductComparisonSchema,
  ProductCriteriaSchema,
  ProductListSchema,
  ReturnSummarySchema,
  StockSchema,
  type ChatAction,
  type Intent,
  type Locale,
  type Order,
  type OrderList,
  type ProductCategory,
  type ProductList,
} from '@careguide/shared';
import { SuggestionsCardSchema } from '../../agent/common-tools.js';
import type { DomainModule, ToolResult } from '../../agent/domain.js';
import { REPAIRABLE_ERRORS } from '../../agent/grounding.js';
import { asksMedicalAdvice, isEmergency } from '../../agent/safety.js';
import { detectLanguage } from '../../agent/text-match.js';
import { LANGUAGE_MARKERS, type StoreVocabulary } from './nlu.js';
import { planFromAction, planWithRules } from './planner.js';
import { answerPrompt, plannerPrompt } from './prompts.js';
import { StoreStateSchema, type StoreState } from './state.js';
import { EMERGENCY, MEDICAL_ADVICE, MESSAGES, composeAnswer } from './templates.js';
import { createStoreTools, type StoreServices } from './tools.js';

const CARDS = {
  products: ProductListSchema,
  product_comparison: ProductComparisonSchema,
  stock: StockSchema,
  orders: OrderListSchema,
  order: OrderSchema,
  return: ReturnSummarySchema,
  suggestions: SuggestionsCardSchema,
};

export function createStoreDomain({
  db,
  ...services
}: StoreServices & { db: Database }): DomainModule {
  return {
    id: 'store',
    tools: createStoreTools(services),
    cards: CARDS,
    actions: new Set<ChatAction['type']>(['compare_products', 'track_order', 'return_order']),
    messages: MESSAGES,
    repairableErrors: new Set([...REPAIRABLE_ERRORS, 'UNKNOWN_PRODUCT']),
    refuse(text) {
      if (isEmergency(text, { inClinic: false }))
        return {
          intent: 'emergency',
          notice: { kind: 'emergency', message: EMERGENCY.notice },
          answer: EMERGENCY.answer,
          suggest: false,
        };
      if (asksMedicalAdvice(text, { inClinic: false }))
        return {
          intent: 'medical_advice',
          notice: { kind: 'scope', message: MEDICAL_ADVICE.notice },
          answer: MEDICAL_ADVICE.answer,
          suggest: true,
        };
      return null;
    },
    parseState: (stored) => StoreStateSchema.parse(stored ?? {}),
    initialState: (locale) => StoreStateSchema.parse({ locale }),
    async beginTurn({ state: stored, locale }) {
      const state = stored as StoreState;
      const vocabulary = await loadVocabulary(db);
      const language = (text: string) => detectLanguage(text, locale, LANGUAGE_MARKERS);
      return {
        knownIds: state.lastProductIds,
        names: vocabulary.products.map((p) => p.name),
        detectLanguage: language,
        plan: (text) => planWithRules(text, language(text), state, vocabulary),
        planAction: planFromAction,
        plannerPrompt: () => plannerPrompt(state, locale),
        answerPrompt,
        compose: composeAnswer,
        inferIntent,
        nextState: (results, intent, replied) => nextState(state, results, intent, replied),
      };
    },
  };
}

async function loadVocabulary(db: Database): Promise<StoreVocabulary> {
  const products = await db.storeProduct.findMany({
    select: { id: true, name: true, category: true },
    orderBy: { position: 'asc' },
  });
  return { products: products.map((p) => ({ ...p, category: p.category as ProductCategory })) };
}

/** The most specific tool of a turn decides its label. */
const INTENT_OF_TOOL: ReadonlyArray<[string, Intent]> = [
  ['prepareReturn', 'return_request'],
  ['getOrderStatus', 'order_status'],
  ['getOrders', 'order_status'],
  ['compareProducts', 'product_comparison'],
  ['checkInventory', 'stock_check'],
  ['searchKnowledgeBase', 'knowledge_question'],
  ['searchProducts', 'product_search'],
];

function inferIntent(results: ToolResult[]): Intent | null {
  const asksForReturn = results.some(
    (r) => r.ok && r.name === 'getOrders' && (r.raw as OrderList).purpose === 'return',
  );
  if (asksForReturn) return 'return_request';
  return INTENT_OF_TOOL.find(([tool]) => results.some((r) => r.name === tool))?.[1] ?? null;
}

const orderState = (order: Order) => ({
  reference: order.reference,
  productIds: order.items.map((i) => i.productId),
});

function nextState(
  state: StoreState,
  results: ToolResult[],
  intent: Intent | null,
  locale: Locale,
): StoreState {
  const next: StoreState = {
    ...state,
    locale,
    lastIntent: intent,
    turnCount: state.turnCount + 1,
  };
  for (const result of results) {
    if (!result.ok) continue;
    switch (result.name) {
      case 'searchProducts': {
        const { criteria } = result.raw as ProductList;
        next.lastCriteria = ProductCriteriaSchema.parse(criteria);
        next.lastProductIds = result.entityIds.slice(0, 20);
        next.selectedProductIds = [];
        break;
      }
      case 'compareProducts':
        next.selectedProductIds = result.entityIds.slice(0, 4);
        break;
      case 'checkInventory':
        if (result.entityIds.length === 1) next.selectedProductIds = result.entityIds;
        break;
      case 'getOrders': {
        const { items } = result.raw as OrderList;
        next.lastOrders = items.map(orderState);
        next.selectedOrder = items.length === 1 ? items[0]!.reference : null;
        break;
      }
      case 'getOrderStatus':
      case 'prepareReturn': {
        const [reference] = result.entityIds;
        // An unknown reference must not leave the previous order selected.
        next.selectedOrder = reference ?? null;
        const order =
          result.name === 'getOrderStatus'
            ? (result.raw as Order | null)
            : ((result.raw as { order?: Order }).order ?? null);
        if (order && !next.lastOrders.some((o) => o.reference === order.reference))
          next.lastOrders = [orderState(order)];
        break;
      }
    }
  }
  return StoreStateSchema.parse(next);
}
