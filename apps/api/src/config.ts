import { GATEWAY_PROTOCOLS, REASONING_EFFORTS, parseGatewayUrl } from '@careguide/ai';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

/** Validated server configuration. Secrets never leave the server process. */
export const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1),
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
  return parsed.data;
}
