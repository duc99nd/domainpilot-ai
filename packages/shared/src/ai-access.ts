import { z } from 'zod';

/**
 * Contract between the web app and the API for the three AI modes.
 *
 * - demo: deterministic rules, no request leaves the server, nobody pays.
 * - sponsored: a language model paid for by the owner of the site; needs an invitation.
 * - byok: a language model paid for by the visitor, through a connection of their own.
 */
export const AiModeSchema = z.enum(['demo', 'sponsored', 'byok']);
export type AiMode = z.infer<typeof AiModeSchema>;

/**
 * What a chat request may say about its mode. Provider, model, price and payer are looked up
 * on the server; unknown fields are an error, so a forged one is refused instead of ignored.
 */
export const ChatAiSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('demo') }),
  z.strictObject({ mode: z.literal('sponsored'), turnId: z.uuid() }),
  z.strictObject({
    mode: z.literal('byok'),
    turnId: z.uuid(),
    connectionId: z.string().min(16).max(64),
    /** Increases when the model or the consent changes. */
    version: z.number().int().min(1),
  }),
]);
export type ChatAi = z.infer<typeof ChatAiSchema>;

/** Stable reasons shown to the visitor in their own language. Never contains provider text. */
export const AI_ERROR_CODES = [
  'AI_MODE_DISABLED',
  'AI_PAUSED',
  'AI_STORE_UNAVAILABLE',
  'AI_BUSY',
  'AI_TURN_IN_PROGRESS',
  'AI_TURN_DUPLICATE',
  'AI_TURN_KEY_REUSED',
  'AI_CONVERSATION_MODE',
  'AI_RATE_LIMITED',
  'AI_VERIFICATION_FAILED',
  'AI_CSRF',
  'INVITATION_INVALID',
  'INVITATION_UNAVAILABLE',
  'GRANT_REQUIRED',
  'GRANT_EXPIRED',
  'GRANT_EXHAUSTED',
  'SPONSOR_LIMIT',
  'BYOK_NOT_CONNECTED',
  'BYOK_CONSENT_REQUIRED',
  'BYOK_LIMIT',
  'BYOK_SPENDING_LIMIT',
  'BYOK_CREDENTIAL_REJECTED',
  'BYOK_PROVIDER_LIMIT',
  'BYOK_COST_UNKNOWN',
  'BYOK_COST_UNEXPECTED',
  'BYOK_OAUTH_FAILED',
  'BYOK_METHOD_UNAVAILABLE',
  'PROVIDER_UNREACHABLE',
  'PROMPT_TOO_LARGE',
] as const;
export const AiErrorCodeSchema = z.enum(AI_ERROR_CODES);
export type AiErrorCode = z.infer<typeof AiErrorCodeSchema>;

/** Who paid for a turn and how many requests left the server for it. */
export const AiTurnMetaSchema = z.object({
  mode: AiModeSchema,
  payer: z.enum(['none', 'owner', 'visitor']),
  /** Requests sent to the provider. Zero for a turn answered by the rules. */
  calls: z.number().int().min(0),
  /** Null when the provider did not report enough to know. */
  costUsd: z.number().min(0).nullable(),
});
export type AiTurnMeta = z.infer<typeof AiTurnMetaSchema>;

export interface AiModelInfo {
  id: string;
  label: string;
  inputUsdPerMTok: number;
  outputUsdPerMTok: number;
}

export interface AiProviderInfo {
  id: string;
  label: string;
  methods: Array<'oauth' | 'manual'>;
  models: AiModelInfo[];
  /** Page where the visitor revokes the credential at the provider. */
  revokeUrl: string;
  priceSource: string;
  priceReviewedOn: string;
}

export interface AiConnectionInfo {
  id: string;
  version: number;
  provider: string;
  method: 'oauth' | 'manual';
  /** `connected` cannot be used for chat until the visitor accepts the costs. */
  state: 'connected' | 'active' | 'blocked';
  blockedReason: AiErrorCode | null;
  model: string | null;
  maxCostUsd: number;
  idleExpiresAt: string;
  expiresAt: string;
  usage: {
    calls: number;
    callLimit: number;
    /** Sum of the known costs and of the reservations of calls whose cost is unknown. */
    reservedUsd: number;
    inputTokens: number | null;
    outputTokens: number | null;
    /** Calls whose real cost the provider did not report. */
    unknownCalls: number;
  };
  /** Spending limit of the credential as the provider reports it; null when it states none. */
  credentialLimit: {
    limitUsd: number;
    remainingUsd: number;
    reset: 'daily' | 'weekly' | 'monthly' | null;
  } | null;
}

/** Everything the interface shows about the modes. No secrets and no totals of other visitors. */
export interface AiStatus {
  csrfToken: string;
  /** Clock of the server, for countdowns in browsers whose clock is wrong. */
  now: string;
  demo: { provider: string; model: string; mock: boolean };
  sponsored: {
    enabled: boolean;
    /** Why a new invitation or turn cannot be used right now. */
    reason: AiErrorCode | null;
    model: string | null;
    grant: {
      state: 'active' | 'expired' | 'exhausted' | 'revoked';
      turnsLeft: number;
      turnLimit: number;
      expiresAt: string;
    } | null;
  };
  byok: {
    enabled: boolean;
    reason: AiErrorCode | null;
    providers: AiProviderInfo[];
    connection: AiConnectionInfo | null;
    limits: { callsPerConnection: number; callsPerDay: number; maxCostCeilingUsd: number };
  };
  turnstileSiteKey: string | null;
  limits: { turnMinutes: number; turnsPerInvitation: number; callsPerTurn: number };
}

export const RedeemInvitationSchema = z.strictObject({
  code: z.string().trim().min(8).max(80),
  turnstileToken: z.string().max(2048).optional(),
});
export const ConnectStartSchema = z.strictObject({
  provider: z.string().max(40),
  turnstileToken: z.string().max(2048).optional(),
  returnTo: z.enum(['settings', 'assistant']).default('settings'),
});
export const ConnectManualSchema = z.strictObject({
  provider: z.string().max(40),
  // Bounded and without spaces or control characters: it becomes an HTTP header.
  key: z.string().regex(/^[\x21-\x7e]{8,300}$/),
});
/** What the provider adds to the return address. It may add more; only these are used. */
export const OAuthCallbackSchema = z.object({
  state: z.string().regex(/^[\w-]{20,100}$/),
  code: z.string().regex(/^[\x21-\x7e]{1,512}$/),
});
export type OAuthCallback = z.infer<typeof OAuthCallbackSchema>;
export const ConnectionRefSchema = z.strictObject({ connectionId: z.string().min(16).max(64) });
export const ConsentSchema = z.strictObject({
  connectionId: z.string().min(16).max(64),
  model: z.string().max(120),
  maxCostUsd: z.number().min(0).max(100),
  accepted: z.literal(true),
});
