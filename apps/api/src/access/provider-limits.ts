import {
  DEFAULT_CALL_LIMITS,
  maxRequestBytes,
  nanoFromUsd,
  nanoWithinUsd,
  worstCaseNano,
  type ModelRoute,
} from '@careguide/ai';
import type { AiErrorCode } from '@careguide/shared';
import { z } from 'zod';

/**
 * The spending limit that a provider enforces for a key. The ledger of this program counts what
 * it sends itself; this is the second barrier, for the case that the ledger is wrong.
 */
export interface KeyLimit {
  limitNano: number;
  remainingNano: number;
  /** When the provider fills the limit up again; null means never. */
  reset: 'daily' | 'weekly' | 'monthly' | null;
  expiresAt: number | null;
}

/** The most that one request can cost, whatever it contains. */
export const maxCallNano = (route: ModelRoute) =>
  worstCaseNano(route, maxRequestBytes(DEFAULT_CALL_LIMITS.maxInputTokens));

const amount = z.number().nonnegative();
/** The part of `GET /api/v1/key` of OpenRouter that matters here. Amounts are US dollars. */
const KeyInfoSchema = z.object({
  data: z.object({
    limit: amount,
    limit_remaining: amount,
    limit_reset: z.enum(['daily', 'weekly', 'monthly']).nullable(),
    expires_at: z.iso.datetime({ offset: true }).nullish(),
    // Such a key could create other keys without a limit.
    is_management_key: z.literal(false).optional(),
  }),
});

/** Null when the key has no limit, or when the answer does not say enough to rely on it. */
export function readKeyLimit(body: unknown): KeyLimit | null {
  const parsed = KeyInfoSchema.safeParse(body);
  if (!parsed.success) return null;
  const { limit, limit_remaining, limit_reset, expires_at } = parsed.data.data;
  return {
    limitNano: nanoFromUsd(limit),
    remainingNano: nanoWithinUsd(limit_remaining),
    reset: limit_reset,
    expiresAt: expires_at ? Date.parse(expires_at) : null,
  };
}

const isUsable = (limit: KeyLimit, now: number) =>
  limit.expiresAt === null || limit.expiresAt > now;

/**
 * The key of the owner must not be able to spend more in a month than the owner has approved.
 * A limit that comes back every day or week could, so it is refused.
 */
export function ownerLimitProblem(
  limit: KeyLimit | null,
  need: { budgetNano: number; nano: number; now: number },
): AiErrorCode | null {
  if (
    !limit ||
    !isUsable(limit, need.now) ||
    limit.limitNano > need.budgetNano ||
    (limit.reset !== null && limit.reset !== 'monthly')
  )
    return 'AI_MODE_DISABLED';
  return limit.remainingNano < need.nano ? 'SPONSOR_LIMIT' : null;
}

/** A visitor's key needs a limit at the provider that covers what the visitor allows here. */
export function visitorLimitProblem(
  limit: KeyLimit | null,
  need: { nano: number; now: number },
): AiErrorCode | null {
  return limit && isUsable(limit, need.now) && limit.remainingNano >= need.nano
    ? null
    : 'BYOK_PROVIDER_LIMIT';
}
