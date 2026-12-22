import { z } from 'zod';
import {
  IntentSchema,
  LocaleSchema,
  OrderReferenceSchema,
  ProductCriteriaSchema,
  ProductIdSchema,
} from '@careguide/shared';

/** What the store assistant remembers between turns: ids and filters, never order contents. */
export const StoreStateSchema = z.object({
  locale: LocaleSchema.default('en'),
  lastIntent: IntentSchema.nullable().default(null),
  turnCount: z.number().int().min(0).default(0),
  lastCriteria: ProductCriteriaSchema.nullable().default(null),
  /** Products of the latest result list, in display order: "the first two". */
  lastProductIds: z.array(ProductIdSchema).max(20).default([]),
  /** Products the user picked from it, for example by comparing them: "which one?". */
  selectedProductIds: z.array(ProductIdSchema).max(4).default([]),
  /** Orders of the latest list, in display order, with the products they contain. */
  lastOrders: z
    .array(z.object({ reference: OrderReferenceSchema, productIds: z.array(ProductIdSchema) }))
    .max(20)
    .default([]),
  /** The order the conversation is about: "this order". */
  selectedOrder: OrderReferenceSchema.nullable().default(null),
});
export type StoreState = z.infer<typeof StoreStateSchema>;
