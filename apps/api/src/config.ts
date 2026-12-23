import { GATEWAY_PROTOCOLS, REASONING_EFFORTS, catalogRoute, parseGatewayUrl } from '@careguide/ai';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');
const text = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined);
/** A limit that can be lowered but not raised above its ceiling. */
const upTo = (ceiling: number) => z.coerce.number().int().min(0).max(ceiling).default(ceiling);

/** Validated server configuration. Secrets never leave the server process. */
export const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(20).default(5),
  WEB_ORIGIN: z.string().default('http://localhost:3000'),
  SESSION_SECRET: z.string().min(16),
  LLM_PROVIDER: z.enum(['mock', 'openai', 'gemini', 'openai-compatible']).default('mock'),
  LLM_MODEL: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(30_000),
  LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(100).max(4000).default(800),
  /** Only for `openai-compatible`. */
  LLM_BASE_URL: z.string().optional(),
  LLM_API_KEY: z.string().optional(),
  LLM_API_PROTOCOL: z
    .enum(['', ...GATEWAY_PROTOCOLS])
    .optional()
    .transform((v) => v || undefined),
  LLM_REASONING_EFFORT: z
    .enum(['', ...REASONING_EFFORTS])
    .optional()
    .transform((v) => v || undefined),
  OPENAI_API_KEY: z.string().optional(),
  GOOGLE_API_KEY: z.string().optional(),
  RETRIEVAL_MODE: z.enum(['lexical', 'vector', 'hybrid']).default('lexical'),
  EMBEDDING_PROVIDER: z.enum(['none', 'local', 'openai', 'gemini']).default('none'),
  EMBEDDING_MODEL: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  /** The API reads the local model from its cache; `pnpm ai:ingest --embeddings local` fills it. */
  EMBEDDING_OFFLINE: z
    .enum(['true', 'false', ''])
    .optional()
    .transform((v) => v !== 'false'),
  EMBEDDING_CACHE_DIR: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  RETRIEVAL_TOP_K: z.coerce.number().int().min(1).max(20).default(5),
  RETRIEVAL_MIN_SCORE: z.coerce.number().min(0).default(0),
  AGENT_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(12).default(6),
  CHAT_MAX_INPUT_CHARS: z.coerce.number().int().min(100).max(4000).default(1000),
  CHAT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(20),
  /** Lets the settings page simulate an LLM outage (for demos and E2E tests). */
  ALLOW_FAILURE_SIMULATION: bool.default(true),

  /**
   * For a site that anyone can open. Demands safe settings, answers only on WEB_ORIGIN and
   * hides everything that is meant for developers.
   */
  PUBLIC_MODE: bool,
  /**
   * Proxies in front of the web app that each append to X-Forwarded-For. With 0 the address of
   * a visitor is unknown, and all visitors share one limit with more room.
   */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),

  /** Conversations and visitors without activity are deleted after this time. */
  RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  /** The two modes in which somebody pays. Both are off unless switched on here. */
  AI_SPONSORED_ENABLED: bool,
  AI_BYOK_ENABLED: bool,
  /** Lets visitors paste a key. Only for an installation that its own users run. */
  AI_BYOK_MANUAL_KEYS: bool,
  /**
   * Also offers providers that do not state the spending limit of a key (OpenAI). Only the
   * ledger of this installation then stands between a mistake and the account.
   */
  AI_BYOK_WITHOUT_PROVIDER_LIMIT: bool,
  AI_CALL_TIMEOUT_MS: z.coerce.number().int().min(1000).max(25_000).default(20_000),

  /** The owner's provider: an entry of the catalog, or an OpenAI-compatible gateway. */
  SPONSORED_PROVIDER: z.enum(['', 'openrouter', 'gateway']).optional(),
  SPONSORED_MODEL: text,
  SPONSORED_API_KEY: text,
  /** Nothing is spent until this is raised. */
  SPONSORED_MONTHLY_BUDGET_USD: z.coerce.number().min(0).max(100).default(0),
  /** Only for `gateway`. The API cannot look these up, so the owner states and dates them. */
  SPONSORED_BASE_URL: text,
  SPONSORED_INPUT_USD_PER_MTOK: z.coerce.number().positive().max(1000).optional(),
  SPONSORED_OUTPUT_USD_PER_MTOK: z.coerce.number().positive().max(1000).optional(),
  SPONSORED_PRICE_REVIEWED_ON: text,
  /** The owner confirms that the account is prepaid or capped by the provider. */
  SPONSORED_HARD_CAP_CONFIRMED: bool,

  AI_SPONSORED_TURNS: upTo(5).pipe(z.number().min(1)),
  AI_SPONSORED_MINUTES: upTo(15).pipe(z.number().min(1)),
  AI_SPONSORED_TURNS_PER_IP_DAY: upTo(10),
  AI_SPONSORED_CALLS_PER_DAY: upTo(50),
  AI_SPONSORED_CALLS_PER_MONTH: upTo(500),
  AI_BYOK_CALLS_PER_CONNECTION: upTo(20),
  AI_BYOK_CALLS_PER_DAY: upTo(40),
  /** The highest limit a visitor can confirm for one connection. */
  AI_BYOK_MAX_COST_USD: z.coerce.number().min(0).max(1).default(1),

  TURNSTILE_SITE_KEY: text,
  TURNSTILE_SECRET_KEY: text,
  /** Tests only: a local server that stands in for every provider, OAuth and Turnstile. */
  AI_TEST_UPSTREAM: text,
});
export type AppConfig = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid configuration: ${fields}`);
  }
  if (parsed.data.LLM_PROVIDER === 'openai-compatible') {
    // Names the setting that is wrong, never its value.
    parseGatewayUrl(parsed.data.LLM_BASE_URL);
    for (const name of ['LLM_API_KEY', 'LLM_MODEL'] as const)
      if (!parsed.data[name]) throw new Error(`LLM_PROVIDER=openai-compatible requires ${name}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.SESSION_SECRET.startsWith('change-me')) {
    throw new Error('SESSION_SECRET must be changed in production');
  }
  checkAccess(parsed.data);
  return parsed.data;
}

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

/** Combinations that would be unsafe stop the start. Messages name settings, never values. */
function checkAccess(config: AppConfig): void {
  const fail = (message: string): never => {
    throw new Error(`Invalid configuration: ${message}`);
  };
  const paid = config.AI_SPONSORED_ENABLED || config.AI_BYOK_ENABLED;
  if (config.AI_TEST_UPSTREAM) {
    if (config.NODE_ENV !== 'test') fail('AI_TEST_UPSTREAM needs NODE_ENV=test');
    if (!LOOPBACK.test(config.AI_TEST_UPSTREAM)) fail('AI_TEST_UPSTREAM must be on this machine');
  }
  // Otherwise the mode that promises "no request leaves the server" could make paid requests.
  if ((paid || config.PUBLIC_MODE) && config.LLM_PROVIDER !== 'mock')
    fail('LLM_PROVIDER must be mock when PUBLIC_MODE or an AI_*_ENABLED mode is on');
  if (paid && config.CHAT_MAX_INPUT_CHARS > 1000)
    fail('CHAT_MAX_INPUT_CHARS must be at most 1000 when an AI_*_ENABLED mode is on');
  // The question of a visitor would go to the owner's account, past the ledger.
  if (paid && ['openai', 'gemini'].includes(config.EMBEDDING_PROVIDER))
    fail('EMBEDDING_PROVIDER must be none or local when an AI_*_ENABLED mode is on');
  // A form for keys must not share its page with a script of somebody else.
  if (config.AI_BYOK_MANUAL_KEYS && config.TURNSTILE_SITE_KEY)
    fail('AI_BYOK_MANUAL_KEYS cannot be combined with TURNSTILE_SITE_KEY');
  if (config.AI_SPONSORED_ENABLED) {
    if (!config.SPONSORED_PROVIDER) fail('AI_SPONSORED_ENABLED needs SPONSORED_PROVIDER');
    if (!config.SPONSORED_API_KEY) fail('AI_SPONSORED_ENABLED needs SPONSORED_API_KEY');
    if (!config.SPONSORED_MODEL) fail('AI_SPONSORED_ENABLED needs SPONSORED_MODEL');
    if (config.SPONSORED_PROVIDER === 'openrouter') {
      if (!catalogRoute('openrouter', config.SPONSORED_MODEL!))
        fail('SPONSORED_MODEL is not in the catalog');
    } else {
      try {
        parseGatewayUrl(config.SPONSORED_BASE_URL);
      } catch {
        fail('SPONSORED_BASE_URL must be an https address without credentials or query');
      }
      if (
        !config.SPONSORED_INPUT_USD_PER_MTOK ||
        !config.SPONSORED_OUTPUT_USD_PER_MTOK ||
        !config.SPONSORED_PRICE_REVIEWED_ON
      )
        fail('SPONSORED_PROVIDER=gateway needs both prices and SPONSORED_PRICE_REVIEWED_ON');
    }
  }
  if (!config.PUBLIC_MODE) return;
  const database = URL.canParse(config.DATABASE_URL) ? new URL(config.DATABASE_URL) : null;
  if (
    !['127.0.0.1', 'localhost'].includes(database?.hostname ?? '') &&
    database?.searchParams.get('sslmode') !== 'verify-full'
  )
    fail('PUBLIC_MODE needs sslmode=verify-full in DATABASE_URL');
  const local = config.NODE_ENV === 'test' && LOOPBACK.test(config.WEB_ORIGIN);
  if (!local && !/^https:\/\/[a-z0-9.-]+$/.test(config.WEB_ORIGIN))
    fail('PUBLIC_MODE needs WEB_ORIGIN as https://host without a path');
  if (config.SESSION_SECRET.length < 32 || config.SESSION_SECRET.startsWith('change-me'))
    fail('PUBLIC_MODE needs a random SESSION_SECRET of at least 32 characters');
  if (config.EMBEDDING_PROVIDER !== 'none' || config.RETRIEVAL_MODE !== 'lexical')
    fail('PUBLIC_MODE needs EMBEDDING_PROVIDER=none and RETRIEVAL_MODE=lexical');
  if (config.ALLOW_FAILURE_SIMULATION) fail('PUBLIC_MODE needs ALLOW_FAILURE_SIMULATION=false');
  if (config.AI_BYOK_MANUAL_KEYS) fail('PUBLIC_MODE does not allow AI_BYOK_MANUAL_KEYS');
  if (config.AI_BYOK_WITHOUT_PROVIDER_LIMIT)
    fail('PUBLIC_MODE does not allow AI_BYOK_WITHOUT_PROVIDER_LIMIT');
  if (paid && !(config.TURNSTILE_SITE_KEY && config.TURNSTILE_SECRET_KEY))
    fail('PUBLIC_MODE with a paid mode needs TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY');
}
