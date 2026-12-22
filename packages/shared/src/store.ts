import { z } from 'zod';
import { addDays, toLocalDate } from './time.js';

/** Contracts and rules of the store-support domain. Every product, order and return is fictional. */

/**
 * Rules of the demo store. The policy documents in data/knowledge-base/store state the
 * same numbers and the order service enforces them; a test keeps the two in sync.
 */
export const STORE_POLICY = {
  /** An unopened item can be returned up to and including this many days after delivery. */
  returnWindowDays: 30,
  /** A prepared return expires after this many minutes. */
  confirmationTtlMinutes: 10,
  shippingFeeVnd: 30_000,
  freeShippingFromVnd: 500_000,
  warrantyMonths: { default: 12, cable: 6 },
} as const;

/** Last local date on which an item can be returned: delivered 1 March → 31 March. */
export function returnDeadline(deliveredAt: Date): string {
  return addDays(toLocalDate(deliveredAt), STORE_POLICY.returnWindowDays);
}

const REFERENCE = '[A-HJ-NP-Z2-9]{8}';
/** "OD-" and eight characters. Healthcare references use "CG-", so the two never overlap. */
export const OrderReferenceSchema = z.string().regex(new RegExp(`^OD-${REFERENCE}$`));
export const ReturnReferenceSchema = z.string().regex(new RegExp(`^RT-${REFERENCE}$`));

export const PRODUCT_CATEGORIES = ['headphones', 'earbuds', 'power-bank', 'cable', 'hub'] as const;
export const ProductCategorySchema = z.enum(PRODUCT_CATEGORIES);
export type ProductCategory = z.infer<typeof ProductCategorySchema>;

export const ProductIdSchema = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .max(80);

export const ProductCriteriaSchema = z
  .object({
    /** Part of a product name, e.g. "Drift". */
    name: z.string().trim().min(2).max(80).optional(),
    category: ProductCategorySchema.optional(),
    wireless: z.boolean().optional(),
    noiseCancelling: z.boolean().optional(),
    minPriceVnd: z.number().int().min(0).max(100_000_000).optional(),
    /** Upper price limit, inclusive. */
    maxPriceVnd: z.number().int().min(0).max(100_000_000).optional(),
    /** Only products that the stock record shows as available. */
    inStock: z.boolean().optional(),
  })
  .strict();
export type ProductCriteria = z.infer<typeof ProductCriteriaSchema>;

/** `unknown`: the stock record is missing, which is not the same as sold out. */
export const AvailabilitySchema = z.enum(['in_stock', 'low_stock', 'out_of_stock', 'unknown']);
export type Availability = z.infer<typeof AvailabilitySchema>;

const LOW_STOCK = 5;
export function availabilityOf(stock: number | null): Availability {
  if (stock === null) return 'unknown';
  if (stock <= 0) return 'out_of_stock';
  return stock < LOW_STOCK ? 'low_stock' : 'in_stock';
}

export const ProductSchema = z.object({
  id: ProductIdSchema,
  name: z.string(),
  category: ProductCategorySchema,
  descriptionVi: z.string(),
  descriptionEn: z.string(),
  priceVnd: z.number().int(),
  wireless: z.boolean().nullable(),
  noiseCancelling: z.boolean().nullable(),
  batteryHours: z.number().int().nullable(),
  weightGrams: z.number().int(),
  warrantyMonths: z.number().int(),
  stock: z.number().int().nullable(),
  availability: AvailabilitySchema,
});
export type Product = z.infer<typeof ProductSchema>;

export const ProductListSchema = z.object({
  criteria: ProductCriteriaSchema,
  total: z.number().int(),
  items: z.array(ProductSchema),
});
export type ProductList = z.infer<typeof ProductListSchema>;

export const ProductComparisonSchema = z.object({
  products: z.array(ProductSchema).min(2).max(4),
  priceSpreadVnd: z.number().int(),
});
export type ProductComparison = z.infer<typeof ProductComparisonSchema>;

export const StockSchema = z.object({
  items: z.array(ProductSchema.pick({ id: true, name: true, stock: true, availability: true })),
});
export type Stock = z.infer<typeof StockSchema>;

export const OrderStatusSchema = z.enum(['PROCESSING', 'SHIPPED', 'DELIVERED']);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

/** Why an item can or cannot be returned today. */
export const ReturnEligibilitySchema = z.enum([
  'eligible',
  'not_delivered',
  'window_closed',
  'already_requested',
]);
export type ReturnEligibility = z.infer<typeof ReturnEligibilitySchema>;

export const ReturnViewSchema = z.object({
  reference: ReturnReferenceSchema,
  status: z.literal('REQUESTED'),
  orderReference: OrderReferenceSchema,
  productId: ProductIdSchema,
  productName: z.string(),
  createdAt: z.string(),
});
export type ReturnView = z.infer<typeof ReturnViewSchema>;

export const OrderItemSchema = z.object({
  productId: ProductIdSchema,
  productName: z.string(),
  quantity: z.number().int(),
  unitPriceVnd: z.number().int(),
  returnEligibility: ReturnEligibilitySchema,
  returnReference: ReturnReferenceSchema.nullable(),
});
export type OrderItem = z.infer<typeof OrderItemSchema>;

export const OrderSchema = z.object({
  reference: OrderReferenceSchema,
  status: OrderStatusSchema,
  placedAt: z.string(),
  shippedAt: z.string().nullable(),
  /** Local date; only while the parcel is on its way. */
  estimatedDelivery: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  /** Local date up to which unopened items can be returned. */
  returnBy: z.string().nullable(),
  carrier: z.string().nullable(),
  /** Last recorded location of the parcel. */
  lastUpdateVi: z.string(),
  lastUpdateEn: z.string(),
  items: z.array(OrderItemSchema).min(1),
  totalVnd: z.number().int(),
});
export type Order = z.infer<typeof OrderSchema>;

export const OrderListSchema = z.object({
  purpose: z.enum(['list', 'track', 'return']),
  items: z.array(OrderSchema),
});
export type OrderList = z.infer<typeof OrderListSchema>;

/** What the user reviews before a return request is created. Built from database rows only. */
export const ReturnSummarySchema = z.object({
  kind: z.literal('RETURN'),
  /** Opaque, single-use token. Only its hash is stored server-side. */
  token: z.string(),
  expiresAt: z.string(),
  orderReference: OrderReferenceSchema,
  item: OrderItemSchema.pick({
    productId: true,
    productName: true,
    quantity: true,
    unitPriceVnd: true,
  }),
  deliveredAt: z.string(),
  returnBy: z.string(),
  windowDays: z.number().int(),
  /** Return policy in the knowledge base, per language; null when it is not ingested. */
  policyDocuments: z.object({ vi: z.string().nullable(), en: z.string().nullable() }),
});
export type ReturnSummary = z.infer<typeof ReturnSummarySchema>;

export const PrepareReturnInputSchema = z
  .object({
    reference: OrderReferenceSchema,
    /** Needed when more than one item of the order can be returned. */
    productId: ProductIdSchema.optional(),
    conversationId: z.string().uuid().optional(),
  })
  .strict();

export const ConfirmReturnInputSchema = z
  .object({
    token: z.string().min(20).max(200),
    /** The user states that the item is unopened, as the return policy requires. */
    unopened: z.boolean(),
  })
  .strict();

export const ReturnResultSchema = z.object({
  kind: z.literal('RETURN'),
  request: ReturnViewSchema,
  /** True when an earlier identical request already produced this result. */
  replayed: z.boolean(),
});
export type ReturnResult = z.infer<typeof ReturnResultSchema>;
