import {
  GATEWAY_PROTOCOLS,
  REASONING_EFFORTS,
  parseGatewayUrl,
  type EmbeddingProviderName,
  type GatewayProtocol,
  type ReasoningEffort,
} from '@careguide/ai';
import {
  DOMAIN_IDS,
  RetrievalModeSchema,
  type DomainId,
  type RetrievalMode,
} from '@careguide/shared';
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

/** What a paid run may use before its owner has approved more with `--full-run-approved`. */
export const UNAPPROVED_LIMITS = { maxRequests: 15, maxOutputTokens: 512 } as const;

export interface GatewayOptions {
  /** Named on the command line and equal to the host of `baseUrl`. */
  host: string;
  baseUrl: string;
  protocol: GatewayProtocol;
  reasoningEffort: ReasoningEffort | null;
}

export interface LiveOptions {
  provider: 'gemini' | 'openai-compatible';
  model: string;
  requestsPerMinute: number;
  /**
   * All dataset splits and retries together. Free tier: for this invocation.
   * Gateway: for all invocations ever, because every request is paid.
   */
  maxRequests: number;
  maxRetries: number;
  /** Set for a paid OpenAI-compatible gateway, null for the free tier. */
  gateway: GatewayOptions | null;
  restart: boolean;
  /** Score the saved cases again. Sends nothing, so it needs no key, approval or budget. */
  rescore: boolean;
}

export interface EvaluationOptions {
  suites: Suite[];
  splits: DatasetSplit[];
  /** Assistants to evaluate. Their datasets and results are never merged. */
  domains: DomainId[];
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
  domain: 'value',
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
  rescore: 'switch',
  'no-save': 'switch',
  'billing-confirmed': 'switch',
  'paid-gateway': 'value',
  'full-run-approved': 'switch',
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
  if (provider !== 'mock' && provider !== 'gemini' && provider !== 'openai-compatible')
    throw new Error(
      `--provider "${provider}" is not allowed: evaluations run in free-tier mode, with mock or ` +
        'gemini, or against a named gateway (openai-compatible)',
    );
  const isGateway = provider === 'openai-compatible';
  const isLive = provider !== 'mock';
  const rescore = flags.has('rescore');
  if (rescore && !isLive) throw new Error('--rescore needs the --provider of a live run');
  if (rescore && flags.has('restart'))
    throw new Error('--rescore reads the checkpoint that --restart would archive');
  if (!isGateway)
    for (const name of ['paid-gateway', 'full-run-approved'])
      if (flags.has(name)) throw new Error(`--${name} needs --provider openai-compatible`);
  // Checked before the key: having a key says nothing about what it may cost.
  if (provider === 'gemini' && !rescore && !flags.has('billing-confirmed'))
    throw new Error(
      'Not run: a live evaluation sends real API requests. Check in Google AI Studio that the ' +
        'project that owns the key is on the free tier without billing, then add --billing-confirmed.',
    );
  if (provider === 'gemini' && !rescore && !env['GOOGLE_API_KEY'])
    throw new Error('Not run: GOOGLE_API_KEY is not set. No results are reported.');
  const gateway = isGateway ? parseGateway(flags, env) : null;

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
  const domain = flags.get('domain') ?? 'healthcare';
  const domains: DomainId[] =
    domain === 'all' ? [...DOMAIN_IDS] : [oneOf('--domain', domain, DOMAIN_IDS)];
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
  if (rescore) {
    if (suite === 'retrieval') throw new Error('--rescore scores agent cases');
    suites = ['agent'];
  }
  if (suites.includes('agent') && retrievalMode !== 'lexical' && embeddings === 'none')
    throw new Error(`Retrieval mode "${retrievalMode}" needs embeddings; pass --embeddings local`);

  const minPass = flags.has('min-pass') ? Number(flags.get('min-pass')) : null;
  if (minPass !== null && !(minPass >= 0 && minPass <= 1))
    throw new Error('--min-pass must be a fraction between 0 and 1');

  const maxRequests = positive(
    '--max-requests',
    flags.get('max-requests') ?? String(isGateway ? UNAPPROVED_LIMITS.maxRequests : 60),
  );
  // The gateway default ignores .env, whose value is chosen for the app.
  const maxOutputTokens = positive(
    '--max-output-tokens',
    flags.get('max-output-tokens') ??
      (isGateway
        ? String(UNAPPROVED_LIMITS.maxOutputTokens)
        : setting('LLM_MAX_OUTPUT_TOKENS', '800')),
  );
  if (rescore) {
    // No request is possible, so no limit applies.
  } else if (isGateway && !flags.has('full-run-approved')) {
    if (
      !flags.has('smoke') ||
      maxRequests > UNAPPROVED_LIMITS.maxRequests ||
      maxOutputTokens > UNAPPROVED_LIMITS.maxOutputTokens
    )
      throw new Error(
        `Not run: without --full-run-approved a gateway run is limited to --smoke, ` +
          `${UNAPPROVED_LIMITS.maxRequests} requests and ${UNAPPROVED_LIMITS.maxOutputTokens} output tokens`,
      );
  } else if (isGateway && !flags.has('max-requests')) {
    throw new Error('--full-run-approved needs an explicit --max-requests');
  }

  return {
    suites,
    splits,
    domains,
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
    requestTimeoutMs: positive(
      'LLM_TIMEOUT_MS',
      setting('LLM_TIMEOUT_MS', isGateway ? '60000' : '30000'),
    ),
    maxOutputTokens,
    live: isLive
      ? {
          provider: isGateway ? 'openai-compatible' : 'gemini',
          model: gateway
            ? gateway.model
            : oneOf('--model', flags.get('model') ?? FREE_TIER_MODELS[0], FREE_TIER_MODELS),
          requestsPerMinute: positive('--rpm', flags.get('rpm') ?? '5', false),
          maxRequests,
          // Every attempt at a gateway is paid, so none is made without a decision.
          maxRetries: isGateway ? 0 : 2,
          restart: flags.has('restart'),
          rescore,
          gateway: gateway?.options ?? null,
        }
      : null,
  };
}

/** A paid run must name the host it may spend money at, whatever .env contains. */
function parseGateway(flags: Map<string, string>, env: Env) {
  if (flags.has('billing-confirmed'))
    throw new Error('--billing-confirmed is about the free tier; a gateway needs --paid-gateway');
  const url = parseGatewayUrl(env['LLM_BASE_URL']);
  const sends = !flags.has('rescore');
  if (sends && flags.get('paid-gateway') !== url.host)
    throw new Error(
      `Not run: a gateway charges for every request. To allow it, add --paid-gateway ${url.host}`,
    );
  if (sends && !env['LLM_API_KEY'])
    throw new Error('Not run: LLM_API_KEY is not set. No results are reported.');
  const model = flags.get('model') ?? env['LLM_MODEL'];
  if (!model) throw new Error('Not run: name the model with --model or LLM_MODEL');
  const options: GatewayOptions = {
    host: url.host,
    baseUrl: url.href,
    protocol: oneOf(
      'LLM_API_PROTOCOL',
      env['LLM_API_PROTOCOL'] || GATEWAY_PROTOCOLS[0],
      GATEWAY_PROTOCOLS,
    ),
    reasoningEffort: env['LLM_REASONING_EFFORT']
      ? oneOf('LLM_REASONING_EFFORT', env['LLM_REASONING_EFFORT'], REASONING_EFFORTS)
      : null,
  };
  return { model, options };
}

/** Agent datasets to run, each with the selected cases; splits without a selected case are left out. */
export function selectAgentCases(
  options: Pick<EvaluationOptions, 'splits' | 'caseIds'> & { domains?: DomainId[] },
) {
  const wanted = (options.domains ?? ['healthcare']).flatMap((domain) =>
    options.splits
      .filter((split) => domain === 'healthcare' || split === 'regression')
      .map((split) => ({ domain, split })),
  );
  const selections = wanted.map(({ domain, split }) => {
    const dataset = loadAgentDataset(split, domain);
    const selected: AgentCase[] = options.caseIds
      ? dataset.cases.filter((c) => options.caseIds!.includes(c.id))
      : dataset.cases;
    return { domain, split, dataset, selected };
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
