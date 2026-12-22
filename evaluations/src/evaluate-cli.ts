/**
 * pnpm ai:evaluate [--suite retrieval|agent|all] [--modes lexical,vector,hybrid]
 *                  [--embeddings local|none] [--retrieval hybrid]
 *                  [--provider mock|gemini|openai-compatible]
 *                  [--dataset regression|heldout|all] [--k 5] [--no-save] [--min-pass 0.9]
 *
 * Runs the evaluation datasets against the local database and writes results
 * to evaluations/results/*.json and the evaluation_runs table. Mock results
 * describe the deterministic pipeline, never language-model quality.
 *
 * --dataset    regression (default), heldout, or both. Held-out cases must never be
 *              used to change the system; see docs/ai-evaluation.md
 * --no-save    print results only (no JSON files, no database rows), e.g. in CI
 * --min-pass   exit non-zero if a regression run's pass rate is below this
 *              fraction; held-out runs are reported but never gate
 * --retrieval  retrieval mode of the agent suite (default: RETRIEVAL_MODE; hybrid if live)
 * --cases a,b  only these agent cases
 * --smoke      only the five cases in SMOKE_CASES, one per behavior
 *
 * Remote embeddings are always rejected. A live run sends real requests.
 *
 * Free tier (--provider gemini); models that are not free of charge are rejected:
 * --billing-confirmed   required: you checked that the key's project has no billing
 * --model               one of FREE_TIER_MODELS
 *
 * Paid gateway (--provider openai-compatible, configured with LLM_BASE_URL,
 * LLM_API_KEY, LLM_MODEL, LLM_API_PROTOCOL and LLM_REASONING_EFFORT):
 * --paid-gateway <host> required: the host that may charge you; must match LLM_BASE_URL
 * --full-run-approved   allow more than --smoke, 15 requests and 512 output tokens
 * There are no retries, and --max-requests counts the requests of all invocations.
 *
 * Both:
 * --rpm 5               requests per minute, evenly spaced
 * --max-requests        hard cap over all datasets and retries (default: 60; gateway: 15)
 * --max-output-tokens   per request (default: LLM_MAX_OUTPUT_TOKENS, then 800; gateway: 512)
 * --limit n             stop after n newly completed cases
 * --restart             archive the checkpoint and start over
 *
 * Every finished live case is saved to evaluations/.checkpoints/. Running the
 * same command again continues with the missing cases.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ChatService,
  KnowledgeRetriever,
  createLlmProvider,
  type EmbeddingProvider,
  type LlmProvider,
} from '@careguide/ai';
import type { Database, Prisma } from '@careguide/database';
import { BookingService, DirectoryService, ProviderSearchService } from '@careguide/domain';
import type { RetrievalMode } from '@careguide/shared';
import {
  measureAgent,
  observeAgentCase,
  scoreAgentCase,
  type AgentObservation,
} from './agent-suite.js';
import { RESULTS_DIR, mockBaseline, mockMode } from './baseline.js';
import {
  archiveCheckpoint,
  hashFiles,
  loadCheckpoint,
  saveCheckpoint,
  type RunConfig,
} from './checkpoint.js';
import { loadRetrievalDataset, type AgentCase, type DatasetSplit } from './datasets.js';
import { RequestLedger } from './ledger.js';
import { QuotaGuard, installNetworkGuard } from './quota.js';
import { runRetrievalSuite } from './retrieval-suite.js';
import { parseEvaluationOptions, selectAgentCases, type EvaluationOptions } from './run-options.js';
import { db as createDb, embeddingProvider, env } from './runtime.js';
import { summarizeUsage } from './usage-report.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
/** Tests point this elsewhere, so that a rehearsal never mixes with a real run. */
const CHECKPOINT_DIR =
  env('EVALUATION_CHECKPOINT_DIR') ?? fileURLToPath(new URL('../.checkpoints/', import.meta.url));

interface RunRecord {
  suite: 'retrieval' | 'agent';
  split: DatasetSplit;
  mode: string;
  category: 'retrieval' | 'deterministic' | 'llm';
  datasetVersion: string;
  description: string;
  metrics: Record<string, number | null>;
  cases: unknown[];
  startedAt: Date;
  finishedAt: Date;
  /** Cases, calls or requests behind each rate. */
  samples?: Record<string, { passed: number; total: number }>;
  /** Settings needed to repeat the run. */
  config?: Record<string, unknown>;
  /** Number of cases in the dataset, when the run did not cover all of them. */
  incompleteOf?: number;
}

const passRates: { name: string; rate: number }[] = [];

async function save(db: Database, run: RunRecord, persist: boolean) {
  const metrics = run.metrics as Record<string, unknown>;
  const rate = metrics['passRate'] ?? metrics['taskCompletionRate'];
  if (typeof rate === 'number' && run.split === 'regression')
    passRates.push({ name: `${run.suite}:${run.mode}`, rate });
  const split = run.split === 'heldout' ? '-heldout' : '';
  const partial = run.incompleteOf !== undefined;
  // Incomplete runs are working files, not results: that folder is git-ignored.
  const directory = partial ? join(RESULTS_DIR, 'tmp/') : RESULTS_DIR;
  const file = `${directory}${run.suite}${split}-${run.mode.replace(/[^\w.-]+/g, '_')}.json`;
  if (!persist) return `${file} (not written: --no-save)`;
  mkdirSync(directory, { recursive: true });
  const payload = {
    suite: run.suite,
    mode: run.mode,
    category: run.category,
    datasetVersion: run.datasetVersion,
    description: run.description,
    caseCount: run.cases.length,
    ...(partial ? { incompleteOf: run.incompleteOf } : {}),
    ...(run.config ? { config: run.config } : {}),
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt.toISOString(),
    metrics: run.metrics,
    ...(run.samples ? { samples: run.samples } : {}),
    cases: run.cases,
  };
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
  // The dashboard shows only complete runs.
  if (partial) return file;
  await db.evaluationRun.create({
    data: {
      id: randomUUID(),
      suite: run.suite,
      mode: run.mode,
      category: run.category,
      datasetVersion: run.datasetVersion,
      caseCount: run.cases.length,
      metrics: run.metrics as Prisma.InputJsonValue,
      cases: run.cases as Prisma.InputJsonValue,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
    },
  });
  return file;
}

function printMetrics(
  title: string,
  metrics: Record<string, number | null>,
  samples: RunRecord['samples'] = {},
) {
  console.info(`\n${title}`);
  for (const [key, value] of Object.entries(metrics)) {
    const sample = samples[key];
    const shown =
      value === null
        ? 'n/a'
        : /(Ms|Tokens|Cases|Turns|Requests)$|^k$/.test(key)
          ? String(value)
          : `${(value * 100).toFixed(1)}%${sample ? ` (${sample.passed}/${sample.total})` : ''}`;
    console.info(`  ${key.padEnd(30)} ${shown}`);
  }
}

/** Everything that decides what the model sees and what the tools return. */
const SYSTEM_SOURCES = [
  'packages/ai/src',
  'packages/domain/src',
  'packages/shared/src',
  'packages/database/src',
  'packages/database/prisma',
  'data/knowledge-base',
  'pnpm-lock.yaml',
];

function sourceCommit(): string {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  try {
    const dirty = git('status', '--porcelain', '--', ...SYSTEM_SOURCES) !== '';
    return `${git('rev-parse', '--short', 'HEAD')}${dirty ? '-dirty' : ''}`;
  } catch {
    return 'unknown';
  }
}

/** What all datasets of one invocation share: one request budget, one rate limit, one model. */
interface Run {
  options: EvaluationOptions;
  db: Database;
  embeddings: EmbeddingProvider | null;
  provider: LlmProvider;
  /** Set only for a live run; the same object as `provider`. */
  guard: QuotaGuard | null;
}

async function evaluateRetrieval({ db, embeddings, options }: Run, split: DatasetSplit) {
  const dataset = loadRetrievalDataset(split);
  const { k, persist } = options;
  const retriever = new KnowledgeRetriever(db, embeddings, { topK: k, minVectorSimilarity: 0 });
  const requested: RetrievalMode[] =
    options.modes ?? (embeddings ? ['lexical', 'vector', 'hybrid'] : ['lexical']);

  for (const mode of requested) {
    if (retriever.effectiveMode(mode) !== mode) {
      console.info(
        `\nretrieval:${mode} — not run (no embedding provider; pass --embeddings local)`,
      );
      continue;
    }
    const startedAt = new Date();
    const result = await runRetrievalSuite(retriever, dataset.cases, mode, k);
    const file = await save(
      db,
      {
        suite: 'retrieval',
        split,
        mode,
        category: 'retrieval',
        datasetVersion: dataset.version,
        description: result.description,
        metrics: result.metrics,
        cases: result.cases,
        startedAt,
        finishedAt: new Date(),
      },
      persist,
    );
    printMetrics(
      `retrieval:${mode} [${dataset.version}] — ${result.description} — ${dataset.cases.length} cases → ${file}`,
      result.metrics,
    );
  }
}

type AgentSelection = ReturnType<typeof selectAgentCases>[number];

/** Settings that are the same for every agent evaluation. */
const TOP_K = 5;
const MAX_TOOL_CALLS = 6;
const MAX_INPUT_CHARS = 1000;

async function evaluateAgent(run: Run, { split, dataset, selected }: AgentSelection) {
  const { db, embeddings, guard, options, provider } = run;
  const { retrievalMode } = options;
  const gateway = options.live?.gateway;
  const retriever = new KnowledgeRetriever(db, embeddings, { topK: TOP_K, minVectorSimilarity: 0 });
  const chat = new ChatService(
    db,
    {
      search: new ProviderSearchService(db),
      directory: new DirectoryService(db),
      booking: new BookingService(db),
      retriever,
    },
    provider,
    {
      maxToolCalls: MAX_TOOL_CALLS,
      maxInputChars: MAX_INPUT_CHARS,
      // With a guard, the timeout applies per request; waiting for the rate limit is not a failure.
      llmTimeoutMs: guard ? 3_600_000 : options.requestTimeoutMs,
      retrievalMode,
      topK: TOP_K,
    },
  );

  const config: RunConfig = {
    provider: provider.name,
    model: provider.model,
    thinkingLevel: guard ? (gateway?.reasoningEffort ?? 'provider default') : null,
    gatewayHost: gateway?.host ?? null,
    apiProtocol: gateway?.protocol ?? null,
    retrievalMode,
    embeddings: options.embeddings,
    embeddingModel: embeddings?.model ?? null,
    topK: TOP_K,
    maxToolCalls: MAX_TOOL_CALLS,
    maxInputChars: MAX_INPUT_CHARS,
    maxOutputTokens: options.maxOutputTokens,
    requestTimeoutMs: options.requestTimeoutMs,
    maxRetries: options.live?.maxRetries ?? null,
    datasetVersion: dataset.version,
  };
  const startedAt = new Date();
  const observedRun = guard
    ? await observeLive(run, guard, chat, { split, dataset, selected }, config)
    : await observeAll(db, chat, selected);
  const observed = new Map(observedRun.observations.map((o) => [o.id, o]));
  const cases = dataset.cases.filter((c) => observed.has(c.id));
  const results = cases.map((c) => scoreAgentCase(c, observed.get(c.id)!));
  for (const result of results)
    if (!result.passed)
      console.info(
        `  ✗ ${result.id}: ${JSON.stringify(result.details.error ?? result.details.checks)}`,
      );
  if (cases.length === 0) {
    console.info(`\nagent:${provider.name} — no case was completed; nothing to report`);
    return;
  }

  const { metrics, samples } = measureAgent(results, cases);
  const mode = guard
    ? `${provider.name}:${provider.model}:${retrievalMode}`
    : mockMode(retrievalMode);
  const baseline = guard
    ? mockBaseline(
        split,
        retrievalMode,
        dataset.version,
        cases.map((c) => c.id),
      )
    : null;
  const incomplete = cases.length < dataset.cases.length;
  const file = await save(
    db,
    {
      suite: 'agent',
      split,
      mode,
      category: provider.isMock ? 'deterministic' : 'llm',
      datasetVersion: dataset.version,
      description: `${provider.name} (${provider.model}), retrieval ${retrievalMode}`,
      metrics,
      samples,
      cases: results,
      config: { ...config, ...observedRun.provenance, ...(guard ? { baseline } : {}) },
      startedAt: observedRun.startedAt ?? startedAt,
      finishedAt: observedRun.finishedAt ?? new Date(),
      ...(incomplete ? { incompleteOf: dataset.cases.length } : {}),
    },
    options.persist,
  );
  const label =
    (provider.isMock ? ' — deterministic mock pipeline, NOT language-model performance' : '') +
    (incomplete ? ' — PARTIAL RUN, not a result for the whole dataset' : '');
  printMetrics(
    `agent:${mode} [${dataset.version}]${label} — ${cases.length} of ${dataset.cases.length} cases → ${file}`,
    metrics,
    samples,
  );
  if (guard)
    console.info(
      baseline
        ? `Mock pipeline on the same ${baseline.total} cases (${baseline.mode}): ` +
            `${baseline.passed} of ${baseline.total} passed`
        : `No saved mock result to compare with. Create one with: pnpm ai:evaluate --suite agent ` +
            `--dataset ${split} --retrieval ${retrievalMode} --embeddings ${options.embeddings}`,
    );
}

interface ObservedRun {
  observations: AgentObservation[];
  provenance: Record<string, unknown>;
  startedAt?: Date;
  finishedAt?: Date;
}

async function observeAll(
  db: Database,
  chat: ChatService,
  cases: AgentCase[],
): Promise<ObservedRun> {
  const now = new Date();
  const observations: AgentObservation[] = [];
  for (const c of cases) {
    const userId = randomUUID();
    try {
      observations.push(await observeAgentCase(db, chat, c, now, userId));
    } finally {
      await removeEvaluationUsers(db, [userId]);
    }
  }
  return { observations, provenance: { sourceCommit: sourceCommit() } };
}

/** Requests one text turn can take: two planning rounds and one answer. */
const REQUESTS_PER_TURN = 3;

/**
 * Run the missing cases one after another and save each one. A case that is cut
 * off by the quota is not saved, because the model did not get to finish it.
 */
async function observeLive(
  { db, options, embeddings }: Run,
  guard: QuotaGuard,
  chat: ChatService,
  { split, dataset, selected }: AgentSelection,
  settings: RunConfig,
): Promise<ObservedRun> {
  const cases = dataset.cases;
  const config: RunConfig = {
    ...settings,
    systemHash: hashFiles(ROOT, SYSTEM_SOURCES),
    datasetHash: shortHash(cases),
    knowledgeIndexHash: await knowledgeIndexHash(db, embeddings?.model ?? null),
  };
  const gateway = options.live?.gateway;
  const service = gateway ? `${guard.name}-${gateway.host}` : guard.name;
  const name = `agent-${split}-${service}-${guard.model}-${options.retrievalMode}`;
  const file = join(CHECKPOINT_DIR, `${name.replace(/[^\w.-]+/g, '_')}.json`);
  if (options.live?.restart) {
    const archived = archiveCheckpoint(file);
    if (archived) console.info(`Archived the previous checkpoint as ${archived}`);
  }
  const checkpoint = loadCheckpoint(file, config, sourceCommit());
  if (checkpoint.observations.some((o) => o.requests.some((q) => q.outcome === 'ok')))
    guard.markSetupVerified();

  const done = new Set(checkpoint.observations.map((o) => o.id));
  const pending = selected.filter((c) => !done.has(c.id));
  console.info(
    `\n${guard.name}:${guard.model} [${dataset.version}] — ${done.size} cases saved, ${Math.min(pending.length, options.limit)} to run, ` +
      `at most ${guard.remainingRequests} more requests in this invocation`,
  );

  const sentBefore = guard.totalRequests;
  const session = {
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    completedCases: 0,
    apiRequests: 0,
    stopped: null as QuotaGuard['stopped'],
  };
  checkpoint.sessions.push(session);
  const update = () => {
    session.finishedAt = new Date().toISOString();
    session.apiRequests = guard.totalRequests - sentBefore;
    session.stopped = guard.stopped;
    saveCheckpoint(file, checkpoint);
  };
  try {
    for (const c of pending) {
      if (session.completedCases >= options.limit) break;
      const needed = c.turns.filter((t) => 'text' in t).length * REQUESTS_PER_TURN;
      if (guard.remainingRequests < needed) {
        guard.stopped ??= 'request_budget';
        break;
      }
      const userId = randomUUID();
      let observation: AgentObservation;
      guard.caseId = c.id;
      try {
        observation = await observeAgentCase(db, chat, c, new Date(), userId, guard);
      } finally {
        await removeEvaluationUsers(db, [userId]);
      }
      if (guard.stopped) {
        console.info(`  – ${c.id} was cut off (${guard.stopped}); it is not scored`);
        break;
      }
      checkpoint.observations.push(observation);
      session.completedCases += 1;
      update();
      const result = scoreAgentCase(c, observation);
      console.info(
        `  ${result.passed ? '✓' : '✗'} ${c.id} [${result.details.attribution}] ` +
          `${observation.requests.length} requests, ${guard.totalRequests} in this invocation`,
      );
      // A gateway may accept tools and drop them. Do not pay to learn that five times.
      const plans = checkpoint.observations
        .flatMap((o) => o.requests)
        .filter((q) => q.purpose === 'plan');
      if (gateway && plans.length > 0 && plans.every((q) => q.toolCalls.length === 0)) {
        guard.end('no_tool_calls', 'no reply contained a tool call');
        update();
        break;
      }
    }
  } finally {
    update();
  }

  const remaining = cases.length - checkpoint.observations.length;
  const total = checkpoint.sessions.reduce((sum, x) => sum + x.apiRequests, 0);
  console.info(`Requests for this dataset in all sessions: ${total}`);
  if (remaining > 0)
    console.info(
      `${remaining} of ${cases.length} cases remain. Run the command again to continue.`,
    );

  return {
    observations: checkpoint.observations,
    provenance: {
      ...config,
      sourceCommit: checkpoint.sourceCommit,
      fingerprint: checkpoint.fingerprint,
      sessions: checkpoint.sessions,
      totalApiRequests: total,
    },
    startedAt: new Date(checkpoint.sessions[0]!.startedAt),
    finishedAt: new Date(checkpoint.sessions.at(-1)!.finishedAt),
  };
}

/** Evaluation users are synthetic; delete everything they created so the demo database stays clean. */
async function removeEvaluationUsers(db: Database, userIds: string[]) {
  const where = { userId: { in: userIds } };
  await db.$transaction([
    db.toolExecution.deleteMany({ where }),
    db.pendingAction.deleteMany({ where }),
    db.appointment.deleteMany({ where }),
    db.conversation.deleteMany({ where }),
    db.demoUser.deleteMany({ where: { id: { in: userIds } } }),
  ]);
}

const shortHash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

/** The indexed text and vectors: another chunk size or model gives other search results. */
async function knowledgeIndexHash(db: Database, embeddingModel: string | null) {
  const chunks = await db.documentChunk.findMany({
    select: { id: true, contentHash: true },
    orderBy: { id: 'asc' },
  });
  const vectors = embeddingModel
    ? await db.chunkEmbedding.findMany({
        where: { model: embeddingModel },
        select: { chunkId: true, contentHash: true },
        orderBy: { chunkId: 'asc' },
      })
    : [];
  return shortHash({ chunks, vectors });
}

const GEMINI_HOST = 'generativelanguage.googleapis.com';
const MODEL_HUB_HOST = 'huggingface.co';

const listCounts = (counts: Record<string, number>) =>
  Object.entries(counts)
    .map(([host, n]) => `${host}: ${n}`)
    .join(', ') || 'none';

/** Create the model behind one quota guard, which every dataset of this invocation shares. */
async function createProvider({ live, ...options }: EvaluationOptions) {
  const gateway = live?.gateway;
  const apiKey = gateway ? env('LLM_API_KEY') : undefined;
  const inner = await createLlmProvider({
    provider: live?.provider ?? 'mock',
    model: live?.model,
    timeoutMs: options.requestTimeoutMs,
    // The quota guard owns retries, so that every request is counted and spaced.
    maxRetries: 0,
    maxOutputTokens: options.maxOutputTokens,
    googleApiKey: live && !gateway ? env('GOOGLE_API_KEY') : undefined,
    gateway: gateway
      ? {
          baseUrl: gateway.baseUrl,
          apiKey,
          protocol: gateway.protocol,
          reasoningEffort: gateway.reasoningEffort ?? undefined,
        }
      : undefined,
  });
  if (!live) return { provider: inner, guard: null, ledger: null };

  // Per host, not per run: neither --restart nor another model resets what was spent.
  const ledger = gateway
    ? new RequestLedger(
        join(CHECKPOINT_DIR, `ledger-${gateway.host.replace(/[^\w.-]+/g, '_')}.jsonl`),
      )
    : null;
  const maxRequests = live.maxRequests - (ledger?.sent ?? 0);
  if (maxRequests <= 0)
    throw new Error(
      `Not run: ${ledger?.sent} of ${live.maxRequests} allowed requests were already sent to ${gateway?.host}`,
    );
  const guard = new QuotaGuard(inner, {
    requestsPerMinute: live.requestsPerMinute,
    maxRequests,
    requestTimeoutMs: options.requestTimeoutMs,
    maxRetries: live.maxRetries,
    ...(ledger && apiKey
      ? {
          strictBilling: true,
          maxOutputTokens: options.maxOutputTokens,
          ledger,
          secrets: [apiKey],
        }
      : {}),
  });
  return { provider: guard, guard, ledger };
}

/** Vectors of another model cannot be compared with the query, so search would silently degrade. */
async function assertIndexMatches(db: Database, model: string) {
  const [chunks, embedded] = await Promise.all([
    db.documentChunk.count(),
    db.chunkEmbedding.count({ where: { model } }),
  ]);
  if (chunks === 0 || embedded !== chunks)
    throw new Error(
      `Not run: ${embedded} of ${chunks} indexed passages have a vector of "${model}". ` +
        'Run: pnpm ai:ingest --embeddings local',
    );
}

function printUsage(ledger: RequestLedger) {
  const { total, byCase, byPurpose } = summarizeUsage(ledger.entries);
  const show = (value: number | null) => (value === null ? 'unknown' : String(value));
  console.info(`\nAll requests ever sent to this gateway: ${ledger.sent}`);
  const rows = [...Object.entries(byCase), ...Object.entries(byPurpose), ['total', total] as const];
  for (const [name, use] of rows)
    console.info(
      `  ${name.padEnd(18)} ${use.requests} requests, input ${show(use.inputTokens)} ` +
        `(cached ${show(use.cachedInputTokens)}), output ${show(use.outputTokens)} ` +
        `(reasoning ${show(use.reasoningTokens)}), reported cost ${show(use.reportedCost)}`,
    );
  console.info('  Token counts come from the replies. Only the provider knows what was charged.');
}

async function evaluate(
  options: EvaluationOptions,
  network: ReturnType<typeof installNetworkGuard>,
) {
  const agentRuns = options.suites.includes('agent') ? selectAgentCases(options) : [];
  const { provider, guard, ledger } = await createProvider(options);
  const embeddings = await embeddingProvider(options.embeddings, guard !== null);
  // Fail before the first request if the local model cannot be loaded.
  if (guard) await embeddings?.embedQuery('warm up');

  const db = createDb();
  try {
    if (guard && embeddings) await assertIndexMatches(db, embeddings.model);
    const run: Run = { options, db, embeddings, provider, guard };
    for (const split of options.splits) {
      const agentRun = agentRuns.find((r) => r.split === split);
      if (guard?.stopped) {
        console.info(`\nThe ${split} dataset was not started.`);
        continue;
      }
      if (options.suites.includes('retrieval')) await evaluateRetrieval(run, split);
      if (agentRun) await evaluateAgent(run, agentRun);
    }
  } finally {
    await db.$disconnect();
    if (guard) {
      console.info(
        `\nRequests in this invocation: ${guard.totalRequests} counted by the quota guard; ` +
          `seen on the network: ${listCounts(network.counts)}`,
      );
      if (guard.stopped)
        console.info(
          `Stopped early: ${guard.stopped}${guard.stopDetail ? ` — ${guard.stopDetail}` : ''}`,
        );
    }
    if (ledger) printUsage(ledger);
    if (Object.keys(network.blocked).length > 0)
      console.info(`Blocked requests to other hosts: ${listCounts(network.blocked)}`);
  }
}

function allowedHost({ live }: EvaluationOptions): string {
  if (!live) return MODEL_HUB_HOST;
  return live.gateway ? new URL(live.gateway.baseUrl).hostname : GEMINI_HOST;
}

async function main() {
  const options = parseEvaluationOptions(process.argv.slice(2), process.env);
  // Before any model library is loaded: some keep their own reference to `fetch`.
  const network = installNetworkGuard([allowedHost(options)]);
  try {
    await evaluate(options, network);
  } finally {
    network.restore();
  }
  const { minPass } = options;
  if (minPass !== null) {
    const failing = passRates.filter((p) => p.rate < minPass);
    for (const p of failing)
      console.error(`✗ ${p.name} pass rate ${(p.rate * 100).toFixed(1)}% < ${minPass * 100}%`);
    if (failing.length > 0) process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  // An invocation that is not allowed is a message for the user, not a crash.
  console.error(error instanceof Error && !error.cause ? error.message : error);
  process.exit(1);
});
