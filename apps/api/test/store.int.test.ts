import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingestKnowledgeBase } from '@careguide/ai';
import { createPrismaClient, type Database } from '@careguide/database';
import type { Order, OrderList, ReturnResult, ReturnSummary, Stock } from '@careguide/shared';
import { Browser, newConversation, startApi } from './harness.js';

const KB_ROOT = fileURLToPath(new URL('../../../data/knowledge-base', import.meta.url));

let db: Database;
let api: { stop(): Promise<void> };

beforeAll(async () => {
  db = createPrismaClient(process.env['TEST_DATABASE_URL']);
  await ingestKnowledgeBase(db, { root: KB_ROOT, embeddings: null, chunkSize: 700, overlap: 100 });
  api = await startApi();
}, 60_000);
afterAll(async () => {
  await api?.stop();
  await db.$disconnect();
});

const domain = 'store' as const;
const ordersOf = async (browser: Browser) => (await browser.json<Order[]>('/store/orders')).body;
const eligible = (orders: Order[]) =>
  orders.find((o) => o.items.length === 1 && o.items[0]!.returnEligibility === 'eligible')!;
const stateOf = async (id: string) =>
  (await db.conversation.findUniqueOrThrow({ where: { id } })).state as Record<string, unknown>;

describe('store assistant over HTTP', () => {
  it.each([
    [
      'Show me wireless headphones under 2,000,000 VND.',
      'Compare the first two.',
      'Which one is in stock?',
      'Only the noise-cancelling ones',
    ],
    [
      'Tìm tai nghe không dây dưới 2 triệu',
      'So sánh hai cái đầu tiên',
      'Cái nào còn hàng?',
      'Chỉ lấy loại có chống ồn',
    ],
  ])('keeps the price limit and the selection: %s', async (search, compare, stock, refine) => {
    const browser = new Browser();
    const id = newConversation();
    const found = await browser.chat(id, { domain, text: search });
    expect(found.tools).toEqual(['searchProducts']);
    const products = found.card<{ items: Array<{ id: string }> }>('products')!;
    expect(products.items.map((p) => p.id)).toEqual(['loop-on-ear', 'drift', 'drift-pro']);

    const compared = await browser.chat(id, { text: compare });
    expect(compared.tools).toEqual(['compareProducts']);
    const checked = await browser.chat(id, { text: stock });
    expect(checked.tools).toEqual(['checkInventory']);
    expect(checked.card<Stock>('stock')!.items).toEqual([
      { id: 'loop-on-ear', name: 'Loop On-Ear', stock: 0, availability: 'out_of_stock' },
      { id: 'drift', name: 'Drift', stock: 12, availability: 'in_stock' },
    ]);
    expect((await stateOf(id))['lastCriteria']).toMatchObject({ maxPriceVnd: 2_000_000 });

    const refined = await browser.chat(id, { text: refine });
    expect(refined.card('products')).toMatchObject({
      criteria: { category: 'headphones', wireless: true, maxPriceVnd: 2_000_000 },
      items: [{ id: 'drift-pro' }],
    });
  });

  it('says that stock is unknown instead of guessing', async () => {
    const reply = await new Browser().chat(newConversation(), {
      domain,
      text: 'Is the Pebble Buds ANC in stock?',
    });
    expect(reply.card<Stock>('stock')!.items[0]).toMatchObject({ availability: 'unknown' });
    expect(reply.text).toContain('no stock record');
  });

  it('shows only the orders of the session and hides everyone else’s', async () => {
    const [alice, bob] = [new Browser(), new Browser()];
    const own = (await ordersOf(bob)).map((o) => o.reference);
    const foreign = (await ordersOf(alice))[0]!.reference;
    expect(own).not.toContain(foreign);

    const id = newConversation();
    const list = await bob.chat(id, { domain, text: 'Where is my order?' });
    expect(list.card<OrderList>('orders')!.items.map((o) => o.reference)).toEqual(own);
    expect(list.text).toContain('Which one');
    const first = await bob.chat(id, { text: 'The first one' });
    expect(first.card<Order>('order')).toMatchObject({ reference: own[0], status: 'SHIPPED' });
    expect(first.text).toContain('Hanoi sorting centre');

    // A foreign and an invented reference get the same answer, in chat and over REST.
    const replies = await Promise.all(
      [foreign, 'OD-ZZZZZZZZ'].map((reference) =>
        bob.chat(newConversation(), { domain, text: `Where is order ${reference}?` }),
      ),
    );
    expect(replies[0]!.text).toBe(replies[1]!.text);
    expect(replies[0]!.parts.map((p) => p.type)).toEqual(replies[1]!.parts.map((p) => p.type));
    const rest = await Promise.all(
      [foreign, 'OD-ZZZZZZZZ'].map((reference) => bob.json(`/store/orders/${reference}`)),
    );
    expect(rest[0]).toEqual(rest[1]);
    expect(rest[0]!.status).toBe(404);
    const button = await bob.chat(newConversation(), {
      domain,
      action: { type: 'return_order', reference: foreign },
    });
    expect(button.card('return')).toBeUndefined();
    expect(button.text).toContain('couldn’t find that order');
  });

  it('prepares a return in chat and creates it once, only after the click', async () => {
    const browser = new Browser();
    const { reference } = eligible(await ordersOf(browser));
    const id = newConversation();
    await browser.chat(id, { domain, text: `Where is ${reference}?` });
    const reply = await browser.chat(id, { text: 'I want to return this order.' });
    expect(reply.tools).toEqual(['prepareReturn']);
    const { token, ...summary } = reply.card<ReturnSummary>('return')!;
    expect(summary).toMatchObject({ orderReference: reference, windowDays: 30 });

    // Asking the assistant to confirm changes nothing.
    await browser.chat(id, { text: 'Yes, confirm it for me' });
    expect(eligible(await ordersOf(browser)).reference).toBe(reference);

    // The token works for its own domain, user and declaration only.
    const confirm = (path: string, body: object, who = browser) =>
      who.json<ReturnResult & { code?: string }>(path, body);
    expect((await confirm('/confirmations', { token, patientName: 'Alex Demo' })).status).toBe(404);
    const other = new Browser();
    expect((await confirm('/store/confirmations', { token, unopened: true }, other)).status).toBe(
      404,
    );
    expect((await confirm('/store/confirmations', { token, unopened: false })).body.code).toBe(
      'UNOPENED_REQUIRED',
    );

    const results = await Promise.all(
      Array.from({ length: 4 }, () => confirm('/store/confirmations', { token, unopened: true })),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body.request.reference)).size).toBe(1);
    const { reference: returnReference } = results[0]!.body.request;

    // The outcome is recorded once in the conversation, and the token was never stored.
    const stored = await browser.json<{ messages: Array<{ parts: Array<{ type: string }> }> }>(
      `/conversations/${id}`,
    );
    const parts = stored.body.messages.flatMap((m) => m.parts);
    expect(parts.filter((p) => p.type === 'data-return_result')).toHaveLength(1);
    expect(JSON.stringify(stored.body)).toContain(returnReference);
    expect(JSON.stringify(stored.body)).not.toContain(token);
    const after = (await ordersOf(browser)).find((o) => o.reference === reference)!;
    expect(after.items[0]!.returnReference).toBe(returnReference);
  });

  it('does not create a return that was dismissed before it was confirmed', async () => {
    const browser = new Browser();
    const { reference } = eligible(await ordersOf(browser));
    const prepared = await browser.json<ReturnSummary>('/store/returns/prepare', { reference });
    const { token } = prepared.body;
    const dismissal = { body: { token } };
    expect((await browser.request('/confirmations/cancel', dismissal)).status).toBe(404);
    expect((await browser.request('/store/confirmations/cancel', dismissal)).status).toBe(204);
    const late = await browser.json<{ code: string }>('/store/confirmations', {
      token,
      unopened: true,
    });
    expect([late.status, late.body.code]).toEqual([409, 'CONFIRMATION_CANCELLED']);
    expect(eligible(await ordersOf(browser)).reference).toBe(reference);
  });

  it('only links an action to a conversation of the same user and domain', async () => {
    const [browser, other] = [new Browser(), new Browser()];
    const { reference } = eligible(await ordersOf(browser));
    const clinic = newConversation();
    await browser.chat(clinic, { domain: 'healthcare', text: 'Hello' });
    const foreign = newConversation();
    await other.chat(foreign, { domain, text: 'Hello' });
    const prepare = async (conversationId: string) =>
      (
        await browser.json<{ code: string }>('/store/returns/prepare', {
          reference,
          conversationId,
        })
      ).body.code;
    expect(await prepare(clinic)).toBe('DOMAIN_MISMATCH');
    expect(await prepare(foreign)).toBe('NOT_FOUND');
  });

  it('explains why an order cannot be returned', async () => {
    const browser = new Browser();
    const orders = await ordersOf(browser);
    const shipped = orders.find((o) => o.status === 'SHIPPED')!;
    const reply = await browser.chat(newConversation(), {
      domain,
      text: `Tôi muốn trả đơn ${shipped.reference}`,
    });
    expect(reply.text).toContain('chưa được giao');
    expect(reply.card('return')).toBeUndefined();
  });

  it('never gives medical advice, and keeps the emergency number', async () => {
    const browser = new Browser();
    for (const [text, expected] of [
      ['How much ibuprofen should I take for a headache?', 'healthcare professional'],
      ['Someone here is not breathing', '115'],
    ] as const) {
      const reply = await browser.chat(newConversation(), { domain, text });
      expect(reply.tools).toEqual([]);
      expect(reply.text).toContain(expected);
    }
  });

  it('validates the product filters of the public endpoint', async () => {
    const browser = new Browser();
    const get = (query: string) => browser.json<{ total: number }>(`/store/products?${query}`);
    expect((await get('category=headphones&wireless=true&maxPriceVnd=2000000')).body.total).toBe(3);
    for (const query of ['category=doctors', 'maxPriceVnd=cheap', 'userId=1'])
      expect((await get(query)).status, query).toBe(400);
  });
});
