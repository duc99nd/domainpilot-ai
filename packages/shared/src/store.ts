import { z } from 'zod';

/** Contracts of the store-support domain. Every product, order and return is fictional. */

/** "OD-" and eight characters. Healthcare references use "CG-", so the two never overlap. */
export const OrderReferenceSchema = z.string().regex(/^OD-[A-HJ-NP-Z2-9]{8}$/);
