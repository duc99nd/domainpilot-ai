import { describe, expect, it } from 'vitest';
import { catalog } from '@careguide/database';
import { detectLanguage } from '../../agent/text-match.js';
import { LANGUAGE_MARKERS, orderReference, productsNamed, referencedPositions } from './nlu.js';
import { planFromAction, planWithRules } from './planner.js';
import { StoreStateSchema } from './state.js';

const vocabulary = { products: catalog.PRODUCTS };
const plan = (text: string, state: object = {}) => {
  const language = detectLanguage(text, 'en', LANGUAGE_MARKERS);
  const { intent, calls } = planWithRules(
    text,
    language,
    StoreStateSchema.parse(state),
    vocabulary,
  );
  return { intent, language, tool: calls[0]?.name, args: calls[0]?.args };
};

const UNDER_2M = { category: 'headphones', wireless: true, maxPriceVnd: 2_000_000 };
const RESULTS = {
  lastCriteria: UNDER_2M,
  lastProductIds: ['loop-on-ear', 'drift', 'drift-pro'],
  lastIntent: 'product_search',
};
const COMPARED = { ...RESULTS, selectedProductIds: ['loop-on-ear', 'drift'] };
const ORDERS = {
  lastOrders: [
    { reference: 'OD-AAAAAAAA', productIds: ['drift-pro'] },
    { reference: 'OD-BBBBBBBB', productIds: ['relay-headset'] },
    { reference: 'OD-CCCCCCCC', productIds: ['pebble-buds', 'link-usb-c'] },
  ],
};

describe('product questions', () => {
  it.each([
    ['Show me wireless headphones under 2,000,000 VND.', 'en'],
    ['Tìm tai nghe không dây dưới 2 triệu', 'vi'],
    ['tim tai nghe khong day duoi 2.000.000 dong', 'vi'],
  ])('%s', (text, language) => {
    expect(plan(text)).toEqual({
      intent: 'product_search',
      language,
      tool: 'searchProducts',
      args: UNDER_2M,
    });
  });

  it.each(['Only the noise-cancelling ones', 'Chỉ lấy loại có chống ồn'])(
    'keeps the earlier filters for "%s"',
    (text) => {
      expect(plan(text, RESULTS).args).toEqual({ ...UNDER_2M, noiseCancelling: true });
    },
  );

  it.each(['Compare the first two.', 'So sánh hai cái đầu tiên'])('%s', (text) => {
    expect(plan(text, RESULTS)).toMatchObject({
      tool: 'compareProducts',
      args: { productIds: ['loop-on-ear', 'drift'] },
    });
  });

  it.each(['Which one is in stock?', 'Cái nào còn hàng?', 'cai nao con hang'])(
    'checks the compared products for "%s"',
    (text) => {
      expect(plan(text, COMPARED)).toMatchObject({
        intent: 'stock_check',
        tool: 'checkInventory',
        args: { productIds: ['loop-on-ear', 'drift'] },
      });
    },
  );

  it('asks a short question when the reference is unclear', () => {
    for (const text of ['Compare them', 'So sánh giúp tôi', 'Is it in stock?'])
      expect(plan(text).tool, text).toBe('askClarification');
    expect(plan('Compare them', RESULTS).tool).toBe('askClarification');
    expect(plan('Do you sell laptops?').tool).toBe('askClarification');
  });

  it('tells similar names apart and keeps the order of the user', () => {
    expect(productsNamed('Compare Drift Pro and Drift', vocabulary)).toEqual([
      'drift-pro',
      'drift',
    ]);
    expect(productsNamed('Is the Pebble Buds ANC available?', vocabulary)).toEqual([
      'pebble-buds-anc',
    ]);
    expect(productsNamed('What is the link to the policy?', vocabulary)).toEqual([]);
  });

  it('reads positions', () => {
    expect(referencedPositions('compare the first and third')).toEqual([1, 3]);
    expect(referencedPositions('hai san pham dau tien')).toEqual([1, 2]);
    expect(referencedPositions('cai thu hai')).toEqual([2]);
  });
});

describe('policy questions', () => {
  it.each([
    'Can I return an unopened headset?',
    'Tai nghe chưa mở hộp có trả lại được không?',
    'How do I return something?',
    'What is the return policy for my order?',
    'How long is the warranty on headphones?',
    'Bảo hành tai nghe bao lâu?',
    'Phí giao hàng cho đơn hàng dưới 500.000 đồng là bao nhiêu?',
    'Can I get a refund for my order?',
    'Do you offer gift wrapping?',
  ])('%s', (text) => {
    expect(plan(text)).toMatchObject({ intent: 'knowledge_question', tool: 'searchKnowledgeBase' });
    // The same after a list of products or orders was shown.
    expect(plan(text, { ...COMPARED, ...ORDERS }).tool).toBe('searchKnowledgeBase');
  });
});

describe('orders and returns', () => {
  it.each(['Where is my order?', 'Đơn hàng của tôi đang ở đâu?', 'don hang cua toi dau roi'])(
    'lists the orders for "%s"',
    (text) => {
      expect(plan(text)).toMatchObject({ tool: 'getOrders', args: { purpose: 'track' } });
    },
  );

  it.each([
    ['The second one', 'OD-BBBBBBBB'],
    ['đơn thứ nhất', 'OD-AAAAAAAA'],
    ['the one with the earbuds', 'OD-CCCCCCCC'],
    ['OD-CCCCCCCC', 'OD-CCCCCCCC'],
  ])('resolves "%s" after "Which one?"', (text, reference) => {
    const { args } = plan(text, { ...ORDERS, lastIntent: 'order_status' });
    expect(args).toEqual({ reference });
  });

  it('looks an unknown reference up instead of guessing', () => {
    expect(orderReference('where is od-zz99zz99?')).toBe('OD-ZZ99ZZ99');
    expect(orderReference('an odd question about code1234')).toBeUndefined();
    expect(plan('Where is OD-10?1').tool).toBe('getOrders');
    expect(plan('Where is OD-1000?')).toMatchObject({
      tool: 'getOrderStatus',
      args: { reference: 'OD-1000' },
    });
  });

  it.each(['I want to return this order.', 'Tôi muốn trả đơn này', 'Can I return this order?'])(
    '%s',
    (text) => {
      expect(plan(text, { ...ORDERS, selectedOrder: 'OD-BBBBBBBB' })).toMatchObject({
        intent: 'return_request',
        tool: 'prepareReturn',
        args: { reference: 'OD-BBBBBBBB' },
      });
      expect(plan(text)).toMatchObject({ tool: 'getOrders', args: { purpose: 'return' } });
    },
  );

  it('picks one item of an order', () => {
    const state = { ...ORDERS, selectedOrder: 'OD-CCCCCCCC', lastIntent: 'return_request' };
    expect(plan('the cable', state).args).toEqual({
      reference: 'OD-CCCCCCCC',
      productId: 'link-usb-c',
    });
  });

  it('accepts only the buttons of the store', () => {
    expect(planFromAction({ type: 'return_order', reference: 'OD-AAAAAAAA' })?.[0]?.name).toBe(
      'prepareReturn',
    );
    expect(planFromAction({ type: 'select_slot', slotId: 'x' })).toBeNull();
  });
});

describe('scope', () => {
  it('greets, and refuses unrelated tasks without a tool', () => {
    expect(plan('Hello')).toMatchObject({ intent: 'greeting', tool: undefined });
    expect(plan('Write a poem about headphones')).toMatchObject({
      intent: 'out_of_scope',
      tool: undefined,
    });
  });
});
