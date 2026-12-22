import { z } from 'zod';
import { IntentSchema, LocaleSchema } from '@careguide/shared';

export const StoreStateSchema = z.object({
  locale: LocaleSchema.default('en'),
  lastIntent: IntentSchema.nullable().default(null),
  turnCount: z.number().int().min(0).default(0),
});
export type StoreState = z.infer<typeof StoreStateSchema>;
