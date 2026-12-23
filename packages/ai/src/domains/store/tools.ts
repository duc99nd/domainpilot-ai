import { z } from 'zod';
import {
  DOC_TYPES_BY_DOMAIN,
  ProductCriteriaSchema,
  ProductIdSchema,
  type Order,
  type OrderList,
  type Product,
  type ReturnEligibility,
} from '@careguide/shared';
import { isDomainError, type OrderService, type ProductService } from '@careguide/domain';
import {
  CLARIFY_TOOL,
  KNOWLEDGE_TOOL,
  clarifyTool,
  knowledgeTool,
} from '../../agent/common-tools.js';
import { ToolError, defineTool, type ToolCatalog } from '../../agent/domain.js';

export interface StoreServices {
  products: ProductService;
  orders: OrderService;
}

/** Result of prepareReturn: a summary to confirm, or the reason why there is none. */
export type PreparedReturn =
  | { outcome: 'prepared' }
  | { outcome: 'not_found' }
  | { outcome: 'choose_item'; order: Order }
  | { outcome: Exclude<ReturnEligibility, 'eligible'>; order: Order };

const ReferenceInput = z.string().min(4).max(20).describe('Order reference, e.g. "OD-7K3P9QXA"');
const ProductIds = z.array(ProductIdSchema);

const compact = ({ descriptionVi: _vi, descriptionEn, ...product }: Product) => ({
  ...product,
  description: descriptionEn,
});

/** What a model needs to write about an order; the card shows the rest. */
const compactOrder = ({ reference, status, estimatedDelivery, deliveredAt, items }: Order) => ({
  reference,
  status,
  estimatedDelivery,
  deliveredAt,
  items: items.map((i) => ({ product: i.productName, canReturn: i.returnEligibility })),
});

/** Order records are private: every call passes the user of the session, never an argument. */
export function createStoreTools({ products, orders }: StoreServices): ToolCatalog {
  const find = async (ids: readonly string[]) => {
    try {
      return await products.getMany(ids);
    } catch (error) {
      if (isDomainError(error)) throw new ToolError('UNKNOWN_PRODUCT', error.message);
      throw error;
    }
  };
  const findOrder = async (userId: string, reference: string): Promise<Order | null> => {
    try {
      return await orders.get(userId, reference);
    } catch (error) {
      if (isDomainError(error) && error.code === 'NOT_FOUND') return null;
      throw error;
    }
  };

  return {
    searchProducts: defineTool({
      description:
        'Search the store catalogue by category, price in VND, wireless, noise cancelling, stock or name. Results are sorted by price.',
      input: ProductCriteriaSchema,
      effect: 'read',
      status: 'searching_products',
      logged: ['category', 'wireless', 'noiseCancelling', 'minPriceVnd', 'maxPriceVnd', 'inStock'],
      async execute(criteria) {
        const result = await products.search(criteria);
        return {
          raw: result,
          modelOutput: { total: result.total, products: result.items.map(compact) },
          cards: result.total > 0 ? [{ type: 'products', data: result }] : [],
          entityIds: result.items.map((p) => p.id),
        };
      },
    }),

    compareProducts: defineTool({
      description: 'Compare 2 to 4 products side by side.',
      input: z.object({ productIds: ProductIds.min(2).max(4) }).strict(),
      effect: 'read',
      status: 'comparing',
      logged: ['productIds'],
      lookup: true,
      async execute({ productIds }) {
        await find(productIds);
        const comparison = await products.compare(productIds);
        return {
          raw: comparison,
          modelOutput: comparison.products.map(compact),
          cards: [{ type: 'product_comparison', data: comparison }],
          entityIds: comparison.products.map((p) => p.id),
        };
      },
    }),

    checkInventory: defineTool({
      description:
        'Current stock of 1 to 4 products. "unknown" means the store has no stock record; say so.',
      input: z.object({ productIds: ProductIds.min(1).max(4) }).strict(),
      effect: 'read',
      status: 'checking_stock',
      logged: ['productIds'],
      lookup: true,
      async execute({ productIds }) {
        const items = (await find(productIds)).map(({ id, name, stock, availability }) => ({
          id,
          name,
          stock,
          availability,
        }));
        return {
          raw: { items },
          modelOutput: items,
          cards: [{ type: 'stock', data: { items } }],
          entityIds: items.map((i) => i.id),
        };
      },
    }),

    getOrders: defineTool({
      description:
        "The user's own orders. purpose: track = the user asks where an order is, return = the user wants to return something, list = overview.",
      input: z.object({ purpose: z.enum(['list', 'track', 'return']).default('list') }).strict(),
      effect: 'read',
      status: 'loading_orders',
      logged: ['purpose'],
      lookup: true,
      templated: true,
      async execute({ purpose }, ctx) {
        const items = await orders.list(ctx.userId);
        const list: OrderList = { purpose, items };
        return {
          raw: list,
          modelOutput: items.map(compactOrder),
          cards: items.length > 0 ? [{ type: 'orders', data: list }] : [],
          entityIds: items.map((o) => o.reference),
        };
      },
    }),

    getOrderStatus: defineTool({
      description: "Shipping status of one of the user's own orders.",
      input: z.object({ reference: ReferenceInput }).strict(),
      effect: 'read',
      status: 'loading_orders',
      lookup: true,
      templated: true,
      async execute({ reference }, ctx) {
        const order = await findOrder(ctx.userId, reference);
        return {
          raw: order,
          modelOutput: order ? compactOrder(order) : { found: false },
          cards: order ? [{ type: 'order', data: order }] : [],
          entityIds: order ? [order.reference] : [],
        };
      },
    }),

    prepareReturn: defineTool({
      description:
        'Check whether an item of one of the user’s own orders can be returned and prepare a review card. It does NOT create the return: the user must confirm in the interface.',
      input: z
        .object({ reference: ReferenceInput, productId: ProductIdSchema.optional() })
        .strict(),
      effect: 'prepare',
      status: 'checking_return',
      templated: true,
      async execute({ reference, productId }, ctx) {
        const order = await findOrder(ctx.userId, reference);
        const refuse = (raw: PreparedReturn) => ({
          raw,
          modelOutput: { prepared: false, reason: raw.outcome },
          cards: order ? [{ type: 'order', data: order }] : [],
          entityIds: order ? [order.reference] : [],
        });
        if (!order) return refuse({ outcome: 'not_found' });
        try {
          const summary = await orders.prepareReturn(
            ctx.userId,
            reference,
            productId,
            ctx.conversationId,
          );
          return {
            raw: { outcome: 'prepared' } satisfies PreparedReturn,
            modelOutput: { prepared: true, awaitingUserConfirmation: true },
            cards: [{ type: 'return', data: summary }],
            entityIds: [order.reference],
          };
        } catch (error) {
          if (!isDomainError(error)) throw error;
          if (error.code === 'RETURN_ITEM_REQUIRED')
            return refuse({ outcome: 'choose_item', order });
          if (error.code === 'RETURN_NOT_ALLOWED')
            return refuse({
              outcome: error.details!['reason'] as Exclude<ReturnEligibility, 'eligible'>,
              order,
            });
          throw error;
        }
      },
    }),

    [KNOWLEDGE_TOOL]: knowledgeTool({
      description:
        'Search the store policies (returns, shipping, warranty, payment). Use for any policy question.',
      filters: { docType: z.enum(DOC_TYPES_BY_DOMAIN.store).optional() },
    }),
    [CLARIFY_TOOL]: clarifyTool,
  };
}
