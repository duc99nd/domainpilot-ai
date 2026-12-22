import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, seedDatabase, type Database } from '@careguide/database';
import { BookingService, OrderService, ProductService } from '../src/index.js';

let db: Database;
let orders: OrderService;

const DAY = 86_400_000;
const at = (offset: number) => new OrderService(db, { now: () => new Date(Date.now() + offset) });

async function newUser(): Promise<string> {
  const id = randomUUID();
  await db.demoUser.create({ data: { id } });
  return id;
}
async function deliveredOrder(userId: string) {
  const list = await orders.list(userId);
  return list.find((o) => o.items.length === 1 && o.items[0]!.returnEligibility === 'eligible')!;
}
const returnsOf = (userId: string) =>
  db.storeReturnRequest.count({ where: { orderItem: { order: { userId } } } });

beforeAll(() => {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url?.includes('_test')) throw new Error('Integration tests need TEST_DATABASE_URL');
  db = createPrismaClient(url);
  orders = new OrderService(db);
});
afterAll(async () => db.$disconnect());

describe('catalogue', () => {
  it('seeds twice without duplicates', async () => {
    const before = await db.storeProduct.count();
    await seedDatabase(db);
    expect(await db.storeProduct.count()).toBe(before);
    expect(before).toBeGreaterThanOrEqual(6);
  });

  it('filters by price, connection and stock, and keeps a missing record apart', async () => {
    const products = new ProductService(db);
    const wireless = { category: 'headphones', wireless: true, maxPriceVnd: 2_000_000 } as const;
    const { items } = await products.search(wireless);
    expect(items.map((p) => p.id)).toEqual(['loop-on-ear', 'drift', 'drift-pro']);
    const available = await products.search({ ...wireless, inStock: true });
    expect(available.items.map((p) => p.id)).toEqual(['drift', 'drift-pro']);
    const earbuds = await products.search({ category: 'earbuds', inStock: true });
    expect(earbuds.items.map((p) => p.id)).toEqual(['pebble-buds']);
    const [unknown] = await products.getMany(['pebble-buds-anc']);
    expect(unknown).toMatchObject({ stock: null, availability: 'unknown' });
  });
});

describe('orders of a session', () => {
  it('are provided once, also under concurrency', async () => {
    const user = await newUser();
    const lists = await Promise.all(Array.from({ length: 5 }, () => orders.list(user)));
    const references = lists.map((list) => list.map((o) => o.reference));
    for (const other of references) expect(other).toEqual(references[0]);
    expect(await db.storeOrder.count({ where: { userId: user } })).toBe(references[0]!.length);
  });

  it('reveal nothing about an order of someone else', async () => {
    const [alice, bob] = [await newUser(), await newUser()];
    const { reference } = await deliveredOrder(alice);
    const failure = (work: Promise<unknown>) =>
      work.then(
        () => 'no error',
        (error: Error & { code: string }) => `${error.code}: ${error.message}`,
      );
    const foreign = await failure(orders.get(bob, reference));
    expect(foreign).toMatch(/^NOT_FOUND/);
    expect(foreign).toBe(await failure(orders.get(bob, 'OD-ZZZZZZZZ')));
    expect(await failure(orders.prepareReturn(bob, reference))).toBe(foreign);
  });
});

describe('returns', () => {
  it('change nothing until confirmed, then create exactly one request', async () => {
    const user = await newUser();
    const order = await deliveredOrder(user);
    const { token } = await orders.prepareReturn(user, order.reference);
    expect(await returnsOf(user)).toBe(0);

    const results = await Promise.all(
      Array.from({ length: 6 }, () => orders.confirmReturn(user, token, true)),
    );
    expect(new Set(results.map((r) => r.request.reference)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await returnsOf(user)).toBe(1);
    expect((await orders.get(user, order.reference)).items[0]).toMatchObject({
      returnEligibility: 'already_requested',
      returnReference: results[0]!.request.reference,
    });
  });

  it('create one request from two prepared confirmations of the same item', async () => {
    const user = await newUser();
    const order = await deliveredOrder(user);
    const prepared = await Promise.all([
      orders.prepareReturn(user, order.reference),
      orders.prepareReturn(user, order.reference),
    ]);
    const settled = await Promise.allSettled(
      prepared.map(({ token }) => orders.confirmReturn(user, token, true)),
    );
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(settled.find((s) => s.status === 'rejected')?.reason).toMatchObject({
      code: 'RETURN_NOT_ALLOWED',
      details: { reason: 'already_requested' },
    });
    expect(await returnsOf(user)).toBe(1);
  });

  it('need the statement that the item is unopened, which can be corrected', async () => {
    const user = await newUser();
    const { token } = await orders.prepareReturn(user, (await deliveredOrder(user)).reference);
    await expect(orders.confirmReturn(user, token, false)).rejects.toMatchObject({
      code: 'UNOPENED_REQUIRED',
    });
    expect((await orders.confirmReturn(user, token, true)).replayed).toBe(false);
  });

  it('cannot be confirmed after they were dismissed or expired, or by someone else', async () => {
    const [user, other] = [await newUser(), await newUser()];
    const { reference } = await deliveredOrder(user);
    const dismissed = await orders.prepareReturn(user, reference);
    await orders.cancelConfirmation(user, dismissed.token);
    await orders.cancelConfirmation(user, dismissed.token);
    await expect(orders.confirmReturn(user, dismissed.token, true)).rejects.toMatchObject({
      code: 'CONFIRMATION_CANCELLED',
    });
    const { token } = await orders.prepareReturn(user, reference);
    await expect(orders.confirmReturn(other, token, true)).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    await expect(at(11 * 60_000).confirmReturn(user, token, true)).rejects.toMatchObject({
      code: 'CONFIRMATION_EXPIRED',
    });
    expect(await returnsOf(user)).toBe(0);
  });

  it('either confirm or dismiss when both arrive together', async () => {
    const user = await newUser();
    const { token } = await orders.prepareReturn(user, (await deliveredOrder(user)).reference);
    const [confirmed, dismissed] = await Promise.allSettled([
      orders.confirmReturn(user, token, true),
      orders.cancelConfirmation(user, token),
    ]);
    expect([confirmed.status, dismissed.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
    expect(await returnsOf(user)).toBe(confirmed.status === 'fulfilled' ? 1 : 0);
  });

  it('follow the policy: delivered, within 30 days, one item at a time', async () => {
    const user = await newUser();
    const list = await orders.list(user);
    const reasonOf = (reference: string, service = orders) =>
      service.prepareReturn(user, reference).then(
        () => 'prepared',
        (e: { code: string; details?: { reason: string } }) => e.details?.reason ?? e.code,
      );
    const shipped = list.find((o) => o.status === 'SHIPPED')!;
    const old = list.find((o) => o.items[0]!.returnEligibility === 'window_closed')!;
    const several = list.find((o) => o.items.length === 2)!;
    expect(await reasonOf(shipped.reference)).toBe('not_delivered');
    expect(await reasonOf(old.reference)).toBe('window_closed');
    expect(await reasonOf(several.reference)).toBe('RETURN_ITEM_REQUIRED');
    const item = several.items[1]!;
    const summary = await orders.prepareReturn(user, several.reference, item.productId);
    expect(summary.item.productId).toBe(item.productId);

    // Delivered 5 days ago: day 30 is still allowed, day 31 is not.
    const recent = await deliveredOrder(user);
    expect(await reasonOf(recent.reference, at(25 * DAY))).toBe('prepared');
    expect(await reasonOf(recent.reference, at(26 * DAY))).toBe('window_closed');
  });

  it('do not mix with appointment confirmations', async () => {
    const user = await newUser();
    const booking = new BookingService(db);
    const slot = await db.appointmentSlot.findFirstOrThrow({
      where: { status: 'AVAILABLE', startsAt: { gt: new Date(Date.now() + DAY) } },
    });
    const visit = await booking.prepareBooking(user, slot.id);
    const goods = await orders.prepareReturn(user, (await deliveredOrder(user)).reference);
    const invalid = { code: 'CONFIRMATION_INVALID' };
    await expect(orders.confirmReturn(user, visit.token, true)).rejects.toMatchObject(invalid);
    await expect(booking.confirm(user, goods.token, 'Alex Demo')).rejects.toMatchObject(invalid);
    await expect(booking.cancelConfirmation(user, goods.token)).rejects.toMatchObject(invalid);
    // Neither attempt consumed a token.
    expect((await orders.confirmReturn(user, goods.token, true)).replayed).toBe(false);
    expect(await db.appointment.count({ where: { userId: user } })).toBe(0);
  });
});
