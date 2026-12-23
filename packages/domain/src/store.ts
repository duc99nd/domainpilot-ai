import { randomUUID } from 'node:crypto';
import { catalog, type Database, type Prisma } from '@careguide/database';
import {
  STORE_POLICY,
  addDays,
  availabilityOf,
  returnDeadline,
  toLocalDate,
  type Order,
  type OrderItem,
  type Product,
  type ProductCategory,
  type ProductComparison,
  type ProductCriteria,
  type ProductList,
  type ReturnEligibility,
  type ReturnResult,
  type ReturnSummary,
} from '@careguide/shared';
import { z } from 'zod';
import {
  Confirmations,
  lockUser,
  randomReference,
  systemClock,
  type Clock,
  type Tx,
} from './confirmations.js';
import { DomainError, isUniqueViolation } from './errors.js';

type ProductRow = Prisma.StoreProductGetPayload<object>;

function toProduct(row: ProductRow): Product {
  return {
    id: row.id,
    name: row.name,
    category: row.category as ProductCategory,
    descriptionVi: row.descriptionVi,
    descriptionEn: row.descriptionEn,
    priceVnd: row.priceVnd,
    wireless: row.wireless,
    noiseCancelling: row.noiseCancelling,
    batteryHours: row.batteryHours,
    weightGrams: row.weightGrams,
    warrantyMonths: row.warrantyMonths,
    stock: row.stock,
    availability: availabilityOf(row.stock),
  };
}

/** Public catalogue. Prices and stock always come from these records, never from documents. */
export class ProductService {
  constructor(private readonly db: Database) {}

  async search(criteria: ProductCriteria): Promise<ProductList> {
    const { name, minPriceVnd, maxPriceVnd, inStock, ...exact } = criteria;
    const rows = await this.db.storeProduct.findMany({
      where: {
        ...exact,
        ...(name ? { name: { contains: name, mode: 'insensitive' } } : {}),
        priceVnd: { gte: minPriceVnd, lte: maxPriceVnd },
        // A missing stock record is not evidence that the product is available.
        ...(inStock ? { stock: { gt: 0 } } : inStock === false ? { stock: 0 } : {}),
      },
      orderBy: [{ priceVnd: 'asc' }, { position: 'asc' }],
    });
    return { criteria, total: rows.length, items: rows.map(toProduct) };
  }

  /** The products in the order asked for. Fails when one does not exist. */
  async getMany(ids: readonly string[]): Promise<Product[]> {
    const wanted = [...new Set(ids)];
    const rows = await this.db.storeProduct.findMany({ where: { id: { in: wanted } } });
    return wanted.map((id) => {
      const row = rows.find((r) => r.id === id);
      if (!row) throw new DomainError('NOT_FOUND', `Product not found: ${id}`);
      return toProduct(row);
    });
  }

  async compare(ids: readonly string[]): Promise<ProductComparison> {
    const products = await this.getMany(ids);
    if (products.length < 2)
      throw new DomainError('VALIDATION_FAILED', 'Choose at least two different products');
    const prices = products.map((p) => p.priceVnd);
    return { products, priceSpreadVnd: Math.max(...prices) - Math.min(...prices) };
  }
}

const orderInclude = {
  items: { include: { product: true, returnRequest: true }, orderBy: { unitPriceVnd: 'desc' } },
} satisfies Prisma.StoreOrderInclude;
type OrderRow = Prisma.StoreOrderGetPayload<{ include: typeof orderInclude }>;
type ItemRow = OrderRow['items'][number];

/** The rule of the return policy, for one item on one day. */
function eligibility(order: OrderRow, item: ItemRow, now: Date): ReturnEligibility {
  if (item.returnRequest) return 'already_requested';
  if (order.status !== 'DELIVERED' || !order.deliveredAt) return 'not_delivered';
  return toLocalDate(now) <= returnDeadline(order.deliveredAt) ? 'eligible' : 'window_closed';
}

function toOrder(row: OrderRow, now: Date): Order {
  return {
    reference: row.reference,
    status: row.status,
    placedAt: row.placedAt.toISOString(),
    shippedAt: row.shippedAt?.toISOString() ?? null,
    estimatedDelivery: row.status === 'DELIVERED' ? null : row.estimatedDelivery,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    returnBy: row.deliveredAt ? returnDeadline(row.deliveredAt) : null,
    carrier: row.carrier,
    lastUpdateVi: row.lastUpdateVi,
    lastUpdateEn: row.lastUpdateEn,
    items: row.items.map((item): OrderItem => ({
      productId: item.productId,
      productName: item.product.name,
      quantity: item.quantity,
      unitPriceVnd: item.unitPriceVnd,
      returnEligibility: eligibility(row, item, now),
      returnReference: item.returnRequest?.reference ?? null,
    })),
    totalVnd: row.items.reduce((sum, i) => sum + i.quantity * i.unitPriceVnd, 0),
  };
}

const ReturnPayloadSchema = z.object({ kind: z.literal('RETURN'), orderItemId: z.string() });
type ReturnPayload = z.infer<typeof ReturnPayloadSchema>;

/**
 * Orders of one demo session and simulated return requests. Every query is scoped to the
 * caller; an order of someone else and an order that does not exist look the same.
 * A return request is a record in the demo database: nothing is shipped or refunded.
 */
export class OrderService {
  private readonly confirmations: Confirmations;

  constructor(
    private readonly db: Database,
    private readonly clock: Clock = systemClock,
  ) {
    this.confirmations = new Confirmations(db, 'store', STORE_POLICY.confirmationTtlMinutes, clock);
  }

  /** Newest first. A new session gets its fictional orders on the first call. */
  async list(userId: string): Promise<Order[]> {
    await this.provide(userId);
    const rows = await this.db.storeOrder.findMany({
      where: { userId },
      include: orderInclude,
      orderBy: { placedAt: 'desc' },
    });
    return rows.map((row) => toOrder(row, this.clock.now()));
  }

  async get(userId: string, reference: string): Promise<Order> {
    return toOrder(await this.findOwn(userId, reference), this.clock.now());
  }

  /** Checks the policy and stores a confirmation. Changes nothing about the order. */
  async prepareReturn(
    userId: string,
    reference: string,
    productId?: string,
    conversationId?: string,
  ): Promise<ReturnSummary> {
    const now = this.clock.now();
    const order = await this.findOwn(userId, reference);
    const candidates = productId
      ? order.items.filter((i) => i.productId === productId)
      : order.items.filter((i) => eligibility(order, i, now) === 'eligible');
    if (productId && candidates.length === 0)
      throw new DomainError('NOT_FOUND', 'This product is not part of the order');
    if (candidates.length > 1)
      throw new DomainError('RETURN_ITEM_REQUIRED', 'Choose which item of the order to return');
    const item = candidates[0] ?? order.items[0]!;
    this.assertReturnable(order, item, now);

    const { token, expiresAt } = await this.confirmations.create<ReturnPayload>(
      userId,
      { kind: 'RETURN', orderItemId: item.id },
      conversationId,
    );
    return {
      kind: 'RETURN',
      token,
      expiresAt: expiresAt.toISOString(),
      orderReference: order.reference,
      item: {
        productId: item.productId,
        productName: item.product.name,
        quantity: item.quantity,
        unitPriceVnd: item.unitPriceVnd,
      },
      deliveredAt: order.deliveredAt!.toISOString(),
      returnBy: returnDeadline(order.deliveredAt!),
      windowDays: STORE_POLICY.returnWindowDays,
      policyDocuments: await this.returnPolicies(),
    };
  }

  /** The only way to create a return request. `unopened` is the user's own statement. */
  async confirmReturn(userId: string, token: string, unopened: boolean): Promise<ReturnResult> {
    try {
      const { resultId, replayed } = await this.confirmations.confirm<ReturnPayload>(
        userId,
        token,
        {
          payload: ReturnPayloadSchema,
          validate() {
            if (!unopened)
              throw new DomainError('UNOPENED_REQUIRED', 'Only unopened items can be returned');
          },
          execute: (tx, payload, actionId, now) =>
            this.createReturn(tx, userId, payload, actionId, now),
        },
      );
      return { kind: 'RETURN', request: await this.getReturn(userId, resultId), replayed };
    } catch (error) {
      // Backstop of the check in createReturn; the constraint on the item decides.
      if (isUniqueViolation(error))
        throw notReturnable('already_requested', 'A return request for this item already exists');
      throw error;
    }
  }

  async cancelConfirmation(userId: string, token: string): Promise<void> {
    await this.confirmations.cancel(userId, token);
  }

  private async createReturn(
    tx: Tx,
    userId: string,
    payload: ReturnPayload,
    idempotencyKey: string,
    now: Date,
  ): Promise<string> {
    // Read again inside the transaction: the order may have changed since the summary.
    const order = await tx.storeOrder.findFirst({
      where: { userId, items: { some: { id: payload.orderItemId } } },
      include: orderInclude,
    });
    const item = order?.items.find((i) => i.id === payload.orderItemId);
    if (!order || !item) throw new DomainError('NOT_FOUND', 'Order not found');
    this.assertReturnable(order, item, now);
    const created = await tx.storeReturnRequest.create({
      data: {
        id: randomUUID(),
        reference: randomReference('RT', 8),
        orderItemId: item.id,
        idempotencyKey,
        createdAt: now,
      },
    });
    return created.id;
  }

  private async getReturn(userId: string, id: string): Promise<ReturnResult['request']> {
    const row = await this.db.storeReturnRequest.findFirst({
      where: { id, orderItem: { order: { userId } } },
      include: { orderItem: { include: { product: true, order: true } } },
    });
    if (!row) throw new DomainError('NOT_FOUND', 'Return request not found');
    return {
      reference: row.reference,
      status: 'REQUESTED',
      orderReference: row.orderItem.order.reference,
      productId: row.orderItem.productId,
      productName: row.orderItem.product.name,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private async returnPolicies(): Promise<ReturnSummary['policyDocuments']> {
    const rows = await this.db.knowledgeDocument.findMany({
      where: { domain: 'store', docType: 'returns' },
      select: { id: true, language: true },
    });
    const find = (language: string) => rows.find((r) => r.language === language)?.id ?? null;
    return { vi: find('vi'), en: find('en') };
  }

  private assertReturnable(order: OrderRow, item: ItemRow, now: Date): void {
    switch (eligibility(order, item, now)) {
      case 'eligible':
        return;
      case 'already_requested':
        throw notReturnable('already_requested', 'A return request for this item already exists');
      case 'not_delivered':
        throw notReturnable('not_delivered', 'This order has not been delivered yet');
      case 'window_closed':
        throw notReturnable(
          'window_closed',
          `Returns close ${STORE_POLICY.returnWindowDays} days after delivery`,
        );
    }
  }

  private async findOwn(userId: string, reference: string): Promise<OrderRow> {
    await this.provide(userId);
    const row = await this.db.storeOrder.findFirst({
      where: { reference, userId },
      include: orderInclude,
    });
    if (!row) throw new DomainError('NOT_FOUND', 'Order not found');
    return row;
  }

  /** Gives a session its orders once. The lock and the unique key make this repeatable. */
  private async provide(userId: string): Promise<void> {
    if (await this.db.storeOrder.findFirst({ where: { userId }, select: { id: true } })) return;
    const now = this.clock.now();
    const daysAgo = (days: number | null) =>
      days === null ? null : new Date(now.getTime() - days * 86_400_000);
    await this.db.$transaction(async (tx) => {
      await lockUser(tx, userId);
      const have = await tx.storeOrder.findMany({
        where: { userId },
        select: { templateKey: true },
      });
      const prices = new Map(catalog.PRODUCTS.map((p) => [p.id, p.priceVnd]));
      for (const template of catalog.ORDER_TEMPLATES) {
        if (have.some((o) => o.templateKey === template.key)) continue;
        await tx.storeOrder.create({
          data: {
            id: randomUUID(),
            reference: randomReference('OD', 8),
            userId,
            templateKey: template.key,
            status: template.status,
            placedAt: daysAgo(template.placedDaysAgo)!,
            shippedAt: daysAgo(template.shippedDaysAgo),
            deliveredAt: daysAgo(template.deliveredDaysAgo),
            estimatedDelivery:
              template.estimatedInDays === null
                ? null
                : addDays(toLocalDate(now), template.estimatedInDays),
            carrier: template.carrier,
            lastUpdateVi: template.lastUpdateVi,
            lastUpdateEn: template.lastUpdateEn,
            items: {
              create: template.items.map((item) => ({
                id: randomUUID(),
                productId: item.productId,
                quantity: item.quantity,
                unitPriceVnd: prices.get(item.productId)!,
              })),
            },
          },
        });
      }
    });
  }
}

function notReturnable(reason: Exclude<ReturnEligibility, 'eligible'>, message: string) {
  return new DomainError('RETURN_NOT_ALLOWED', message, { reason });
}
