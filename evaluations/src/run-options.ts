import type { EmbeddingProviderName } from '@careguide/ai';
import { RetrievalModeSchema, type RetrievalMode } from '@careguide/shared';
import {
  DATASET_SPLITS,
  SMOKE_CASES,
  loadAgentDataset,
  type AgentCase,
  type DatasetSplit,
} from './datasets.js';

/**
 * Command-line options, validated as a whole before anything is initialized: no
 * database, model or network access may happen for an invocation that is not allowed.
 */

type Env = Record<string, string | undefined>;
export type Suite = 'retrieval' | 'agent';

/**
 * Models that Google's pricing page lists as free of charge on the free tier
 * (checked on 2026-12-22). A live evaluation accepts no other model.
 */
export const FREE_TIER_MODELS = ['gemini-3.5-flash-lite'] as const;

export interface LiveOptions {
  provider: 'gemini';
  model: string;
  requestsPerMinute: number;
  /** For the whole invocation: all dataset splits and all retries together. */
  maxRequests: number;
  restart: boolean;
}

export interface EvaluationOptions {
  suites: Suite[];
  splits: DatasetSplit[];
  persist: boolean;
  k: number;
  /** Modes of the retrieval suite; null means every mode the embeddings allow. */
  modes: RetrievalMode[] | null;
  /** Retrieval mode of the agent suite. */
  retrievalMode: RetrievalMode;
  embeddings: 'none' | 'local';
  minPass: number | null;
  /** Agent cases to run; null means all. */
  caseIds: readonly string[] | null;
  /** Newly completed live cases before the run pauses. */
  limit: number;
  requestTimeoutMs: number;
  maxOutputTokens: number;
  /** Set only for a run that sends requests to a model API. */
  live: LiveOptions | null;
}

/** `value` flags need a value. A `switch` is on when present and accepts only `true`. */
type FlagKinds = Record<string, 'value' | 'switch'>;

const EVALUATION_FLAGS: FlagKinds = {
  suite: 'value',
  dataset: 'value',
  modes: 'value',
  k: 'value',
  embeddings: 'value',
  retrieval: 'value',
  provider: 'value',
  model: 'value',
  rpm: 'value',
  'max-requests': 'value',
  'max-output-tokens': 'value',
  'min-pass': 'value',
  cases: 'value',
  limit: 'value',
  smoke: 'switch',
  restart: 'switch',
  'no-save': 'switch',
  'billing-confirmed': 'switch',
};

const INGEST_FLAGS: FlagKinds = {
  embeddings: 'value',
  reembed: 'switch',
  verbose: 'switch',
  'billing-confirmed': 'switch',
};

/**
 * Strict parser: an unknown, repeated or malformed flag is an error. Ignoring
 * one could silently drop a safety setting such as `--max-requests`.
 */
export function parseFlags(argv: readonly string[], kinds: FlagKinds): Map<string, string> {
  const flags = new Map<string, string>();
  const args = argv.filter((arg) => arg !== '--');
  for (let i = 0; i < args.length; i += 1) {
    const match = /^--([^=]+)(?:=(.*))?$/s.exec(args[i]!);
    if (!match) throw new Error(`Unexpected argument "${args[i]}"`);
    const name = match[1]!;
    const kind = Object.hasOwn(kinds, name) ? kinds[name] : undefined;
    if (!kind) throw new Error(`Unknown option --${name}`);
    if (flags.has(name)) throw new Error(`--${name} is given more than once`);
    let value = match[2];
    if (value === undefined && args[i + 1] !== undefined && !args[i + 1]!.startsWith('--'))
      value = args[(i += 1)];
    if (kind === 'switch') {
      if (value !== undefined && value !== 'true')
        throw new Error(`--${name} is a switch: leave it out to turn it off (got "${value}")`);
      value = 'true';
    }
    if (!value) throw new Error(`--${name} needs a value`);
    flags.set(name, value);
  }
  return flags;
}

function positive(name: string, raw: string, integer = true): number {
  const value = Number(raw);
  if (!(Number.isFinite(value) && value > 0) || (integer && !Number.isInteger(value)))
    throw new Error(`${name} must be a positive ${integer ? 'integer' : 'number'} (got "${raw}")`);
  return value;
}

function oneOf<T extends string>(name: string, value: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value))
    throw new Error(`${name} "${value}" is not allowed; use ${allowed.join(' or ')}`);
  return value as T;
}

export function parseEvaluationOptions(argv: readonly string[], env: Env): EvaluationOptions {
  const flags = parseFlags(argv, EVALUATION_FLAGS);
  const setting = (name: string, fallback: string) => env[name] || fallback;

  const provider = flags.get('provider') ?? 'mock';
  if (provider !== 'mock' && provider !== 'gemini')
    throw new Error(
      `--provider "${provider}" is not allowed: evaluations run in free-tier mode, with mock or gemini`,
    );
  const isLive = provider === 'gemini';
  // Checked before the key: having a key says nothing about what it may cost.
  if (isLive && !flags.has('billing-confirmed'))
    throw new Error(
      'Not run: a live evaluation sends real API requests. Check in Google AI Studio that the ' +
        'project that owns the key is on the free tier without billing, then add --billing-confirmed.',
    );
  if (isLive && !env['GOOGLE_API_KEY'])
    throw new Error('Not run: GOOGLE_API_KEY is not set. No results are reported.');

  // Live runs have fixed defaults, so that .env cannot change what is being measured.
  const embeddings =
    flags.get('embeddings') ?? (isLive ? 'local' : setting('EMBEDDING_PROVIDER', 'none'));
  if (embeddings !== 'none' && embeddings !== 'local')
    throw new Error(
      `Embedding provider "${embeddings}" is not allowed: evaluations never call a remote ` +
        'embedding API. Pass --embeddings local (or none, for lexical retrieval).',
    );
  const retrievalMode = RetrievalModeSchema.parse(
    flags.get('retrieval') ?? (isLive ? 'hybrid' : setting('RETRIEVAL_MODE', 'lexical')),
  );

  let suites: Suite[] = ['retrieval', 'agent'];
  const suite = flags.get('suite') ?? 'all';
  if (suite !== 'all') suites = [oneOf('--suite', suite, ['retrieval', 'agent'])];
  let splits: DatasetSplit[] = [...DATASET_SPLITS];
  const dataset = flags.get('dataset') ?? 'regression';
  if (dataset !== 'all') splits = [oneOf('--dataset', dataset, DATASET_SPLITS)];

  let caseIds: readonly string[] | null = null;
  if (flags.has('smoke')) {
    if (flags.has('cases')) throw new Error('--smoke already selects its cases; drop --cases');
    if (flags.has('dataset') && dataset !== 'regression')
      throw new Error('--smoke uses the regression dataset only');
    caseIds = SMOKE_CASES;
  } else if (flags.has('cases')) {
    caseIds = flags
      .get('cases')!
      .split(',')
      .map((id) => id.trim());
  }
  if (caseIds) {
    if (suite === 'retrieval') throw new Error('--smoke and --cases select agent cases');
    suites = ['agent'];
  }
  if (suites.includes('agent') && retrievalMode !== 'lexical' && embeddings === 'none')
    throw new Error(`Retrieval mode "${retrievalMode}" needs embeddings; pass --embeddings local`);

  const minPass = flags.has('min-pass') ? Number(flags.get('min-pass')) : null;
  if (minPass !== null && !(minPass >= 0 && minPass <= 1))
    throw new Error('--min-pass must be a fraction between 0 and 1');

  return {
    suites,
    splits,
    persist: !flags.has('no-save'),
    k: positive('--k', flags.get('k') ?? setting('RETRIEVAL_TOP_K', '5')),
    modes:
      flags
        .get('modes')
        ?.split(',')
        .map((mode) => RetrievalModeSchema.parse(mode.trim())) ?? null,
    retrievalMode,
    embeddings,
    minPass,
    caseIds,
    limit: flags.has('limit') ? positive('--limit', flags.get('limit')!) : Infinity,
    requestTimeoutMs: positive('LLM_TIMEOUT_MS', setting('LLM_TIMEOUT_MS', '30000')),
    maxOutputTokens: positive(
      '--max-output-tokens',
      flags.get('max-output-tokens') ?? setting('LLM_MAX_OUTPUT_TOKENS', '800'),
    ),
    live: isLive
      ? {
          provider: 'gemini',
          model: oneOf('--model', flags.get('model') ?? FREE_TIER_MODELS[0], FREE_TIER_MODELS),
          requestsPerMinute: positive('--rpm', flags.get('rpm') ?? '5', false),
          maxRequests: positive('--max-requests', flags.get('max-requests') ?? '60'),
          restart: flags.has('restart'),
        }
      : null,
  };
}

/** Agent datasets to run, each with the selected cases; splits without a selected case are left out. */
export function selectAgentCases(options: Pick<EvaluationOptions, 'splits' | 'caseIds'>) {
  const selections = options.splits.map((split) => {
    const dataset = loadAgentDataset(split);
    const selected: AgentCase[] = options.caseIds
      ? dataset.cases.filter((c) => options.caseIds!.includes(c.id))
      : dataset.cases;
    return { split, dataset, selected };
  });
  const found = new Set(selections.flatMap((s) => s.selected.map((c) => c.id)));
  const unknown = options.caseIds?.filter((id) => !found.has(id)) ?? [];
  if (unknown.length > 0) throw new Error(`Unknown case ids: ${unknown.join(', ')}`);
  return selections.filter((s) => s.selected.length > 0);
}

export interface IngestOptions {
  embeddings: EmbeddingProviderName;
  reembed: boolean;
  verbose: boolean;
}

/** Ingestion may use a remote embedding API, but only after an explicit confirmation. */
export function parseIngestOptions(argv: readonly string[], env: Env): IngestOptions {
  const flags = parseFlags(argv, INGEST_FLAGS);
  const embeddings = oneOf(
    'Embedding provider',
    flags.get('embeddings') ?? (env['EMBEDDING_PROVIDER'] || 'none'),
    ['none', 'local', 'openai', 'gemini'],
  );
  if ((embeddings === 'openai' || embeddings === 'gemini') && !flags.has('billing-confirmed'))
    throw new Error(
      `Not run: "${embeddings}" embeddings send every document to a remote API, which can cost ` +
        'money. Add --billing-confirmed, or use --embeddings local.',
    );
  return { embeddings, reembed: flags.has('reembed'), verbose: flags.has('verbose') };
}
