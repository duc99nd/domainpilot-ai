/**
 * pnpm ai:evaluate [--suite retrieval|agent|all] [--modes lexical,vector,hybrid]
 *                  [--embeddings local|openai|gemini] [--provider mock|openai|gemini]
 *                  [--dataset regression|heldout|all] [--k 5] [--no-save] [--min-pass 0.9]
 *
 * Runs the evaluation datasets against the local database and writes results
 * to evaluations/results/*.json and the evaluation_runs table. Real LLM runs
 * only happen when --provider names one AND its API key is set; otherwise the
 * suite is reported as "not run". Mock results describe the deterministic
 * pipeline, never language-model quality.
 *
 * --dataset    regression (default), heldout, or both. Held-out cases must never be
 *              used to change the system; see docs/ai-evaluation.md
 * --no-save    print results only (no JSON files, no database rows), e.g. in CI
 * --min-pass   exit non-zero if a regression run's pass rate is below this
 *              fraction; held-out runs are reported but never gate
 * --retrieval  retrieval mode of the agent suite (default: RETRIEVAL_MODE)
 *
 * Options for a live provider (agent suite only):
 * --billing-confirmed   required: you checked what this API key can be charged
 * --model               model id (default: LLM_MODEL, then the provider default)
 * --rpm 5               requests per minute, evenly spaced
 * --max-requests 60     hard cap on API requests of this process, retries included
 * --max-output-tokens   per request (default: LLM_MAX_OUTPUT_TOKENS, then 800)
 * --cases a,b           only these case ids
 * --limit n             stop after n newly completed cases
 * --restart             archive the checkpoint and start over
 *
 * Every finished case is saved to evaluations/.checkpoints/. Running the same
 * command again continues with the missing cases.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ChatService,
  KnowledgeRetriever,
  createLlmProvider,
  type LlmProviderName,
} from '@careguide/ai';
import type { Database, Prisma } from '@careguide/database';
import { BookingService, DirectoryService, ProviderSearchService } from '@careguide/domain';
import { RetrievalModeSchema, type RetrievalMode } from '@careguide/shared';
import { execFileSync } from 'node:child_process';
import {
  measureAgent,
  observeAgentCase,
  scoreAgentCase,
  type AgentObservation,
} from './agent-suite.js';
import { archiveCheckpoint, hashFiles, loadCheckpoint, saveCheckpoint } from './checkpoint.js';
import {
  DATASET_SPLITS,
  loadAgentDataset,
  loadRetrievalDataset,
  type AgentCase,
  type DatasetSplit,
} from './datasets.js';
import { QuotaGuard, installNetworkGuard } from './quota.js';
import { runRetrievalSuite } from './retrieval-suite.js';
import { db as createDb, embeddingProvider, env, flag } from './runtime.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CHECKPOINT_DIR = fileURLToPath(new URL('../.checkpoints/', import.meta.url));
const RESULTS_DIR = fileURLToPath(new URL('../results/', import.meta.url));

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
  const base = `${RESULTS_DIR}${run.suite}${split}-${run.mode.replace(/[^\w.-]+/g, '_')}`;
  const partial = run.incompleteOf !== undefined;
  const file = `${base}${partial ? '-partial' : ''}.json`;
  if (!persist) return `${file} (not written: --no-save)`;
  mkdirSync(RESULTS_DIR, { recursive: true });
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
  rmSync(`${base}-partial.json`, { force: true });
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

function numberFlag(name: string, fallback: number): number {
  const value = Number(flag(name) ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`--${name} must be a positive number`);
  return value;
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

async function evaluateRetrieval(db: Database, split: DatasetSplit, persist: boolean) {
  const dataset = loadRetrievalDataset(split);
  const k = Number(flag('k') ?? env('RETRIEVAL_TOP_K', '5'));
  const embeddings = await embeddingProvider(flag('embeddings'));
  const retriever = new KnowledgeRetriever(db, embeddings, { topK: k, minVectorSimilarity: 0 });
  const requested = (flag('modes') ?? (embeddings ? 'lexical,vector,hybrid' : 'lexical'))
    .split(',')
    .map((m) => RetrievalModeSchema.parse(m.trim())) as RetrievalMode[];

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

const API_HOSTS: Record<string, string> = {
  gemini: 'generativelanguage.googleapis.com',
  openai: 'api.openai.com',
};

async function evaluateAgent(db: Database, split: DatasetSplit, persist: boolean) {
  const dataset = loadAgentDataset(split);
  const providerName = (flag('provider') ?? 'mock') as LlmProviderName;
  const live = providerName !== 'mock';
  const key = providerName === 'openai' ? env('OPENAI_API_KEY') : env('GOOGLE_API_KEY');
  if (live && !key) {
    console.info(
      `\nagent:${providerName} — not run (no API key configured; no results are reported)`,
    );
    return;
  }
  if (live && flag('billing-confirmed') === undefined) {
    console.info(
      `\nagent:${providerName} — not run. A live run sends real API requests. Check the billing ` +
        'status of the project that owns the key, then add --billing-confirmed.',
    );
    return;
  }

  const timeoutMs = Number(env('LLM_TIMEOUT_MS', '30000'));
  const maxOutputTokens = numberFlag(
    'max-output-tokens',
    Number(env('LLM_MAX_OUTPUT_TOKENS', '800')),
  );
  const inner = await createLlmProvider({
    provider: providerName,
    model: flag('model') ?? env('LLM_MODEL'),
    timeoutMs,
    // The quota guard owns retries, so that every request is counted and spaced.
    maxRetries: 0,
    maxOutputTokens,
    openaiApiKey: env('OPENAI_API_KEY'),
    googleApiKey: env('GOOGLE_API_KEY'),
  });
  const guard = live
    ? new QuotaGuard(inner, {
        requestsPerMinute: numberFlag('rpm', 5),
        maxRequests: numberFlag('max-requests', 60),
        requestTimeoutMs: timeoutMs,
        maxRetries: 2,
      })
    : null;
  const provider = guard ?? inner;
  const embeddings = await embeddingProvider(flag('embeddings'));
  const retriever = new KnowledgeRetriever(db, embeddings, { topK: 5, minVectorSimilarity: 0 });
  // Load the local model now: its library checks for updates online, which a live run blocks.
  if (live) await embeddings?.embedQuery('warm up');
  const wanted = RetrievalModeSchema.parse(flag('retrieval') ?? env('RETRIEVAL_MODE', 'lexical'));
  const retrievalMode = retriever.effectiveMode(wanted);
  if (retrievalMode !== wanted)
    throw new Error(`Retrieval mode "${wanted}" needs embeddings; pass --embeddings local`);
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
      maxToolCalls: 6,
      maxInputChars: 1000,
      // With a guard, the timeout applies per request; waiting for the rate limit is not a failure.
      llmTimeoutMs: guard ? 3_600_000 : timeoutMs,
      retrievalMode,
      topK: 5,
    },
  );

  const config = {
    provider: provider.name,
    model: provider.model,
    retrievalMode,
    embeddings: embeddings ? (flag('embeddings') ?? env('EMBEDDING_PROVIDER', 'none')!) : 'none',
    maxOutputTokens,
    datasetVersion: dataset.version,
  };
  const startedAt = new Date();
  const run = guard
    ? await observeLive(db, chat, guard, dataset.cases, split, config)
    : await observeAll(db, chat, dataset.cases);
  const observed = new Map(run.observations.map((o) => [o.id, o]));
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
  const baseMode = provider.isMock ? 'mock' : `${provider.name}:${provider.model}`;
  // The mock result in lexical mode is the offline baseline that CI checks.
  const mode = provider.isMock && retrievalMode !== 'lexical' ? `mock-${retrievalMode}` : baseMode;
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
      config: { ...config, ...run.provenance },
      startedAt: run.startedAt ?? startedAt,
      finishedAt: run.finishedAt ?? new Date(),
      ...(incomplete ? { incompleteOf: dataset.cases.length } : {}),
    },
    persist,
  );
  const label = provider.isMock
    ? ' — deterministic mock pipeline, NOT language-model performance'
    : incomplete
      ? ' — PARTIAL RUN, not a result for the whole dataset'
      : '';
  printMetrics(
    `agent:${mode} [${dataset.version}]${label} — ${cases.length} of ${dataset.cases.length} cases → ${file}`,
    metrics,
    samples,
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
  db: Database,
  chat: ChatService,
  guard: QuotaGuard,
  cases: AgentCase[],
  split: DatasetSplit,
  config: Record<string, string | number | null>,
): Promise<ObservedRun> {
  const systemHash = hashFiles(ROOT, SYSTEM_SOURCES);
  const casesHash = createHash('sha256').update(JSON.stringify(cases)).digest('hex').slice(0, 16);
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ systemHash, casesHash, config }))
    .digest('hex')
    .slice(0, 16);
  const file = `${CHECKPOINT_DIR}agent-${split}-${`${guard.name}-${guard.model}`.replace(/[^\w.-]+/g, '_')}.json`;
  if (flag('restart') !== undefined) {
    const archived = archiveCheckpoint(file);
    if (archived) console.info(`Archived the previous checkpoint as ${archived}`);
  }
  const commit = sourceCommit();
  const checkpoint = loadCheckpoint(file, fingerprint, {
    ...config,
    sourceCommit: commit,
    systemHash,
  });

  if (checkpoint.observations.some((o) => o.requests.some((q) => q.outcome === 'ok')))
    guard.markSetupVerified();

  const only = flag('cases')?.split(',');
  const unknown = only?.filter((id) => !cases.some((c) => c.id === id)) ?? [];
  if (unknown.length > 0) throw new Error(`Unknown case ids: ${unknown.join(', ')}`);
  const limit = flag('limit') === undefined ? Infinity : numberFlag('limit', 1);
  const done = new Set(checkpoint.observations.map((o) => o.id));
  const pending = cases.filter((c) => !done.has(c.id) && (!only || only.includes(c.id)));
  console.info(
    `\n${guard.name}:${guard.model} — ${done.size} cases saved, ${Math.min(pending.length, limit)} to run, ` +
      `at most ${guard.remainingRequests} requests`,
  );

  const network = installNetworkGuard([API_HOSTS[guard.name] ?? '']);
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
    session.apiRequests = guard.totalRequests;
    session.stopped = guard.stopped;
    saveCheckpoint(file, checkpoint);
  };
  try {
    for (const c of pending) {
      if (session.completedCases >= limit) break;
      const needed = c.turns.filter((t) => 'text' in t).length * REQUESTS_PER_TURN;
      if (guard.remainingRequests < needed) {
        guard.stopped ??= 'request_budget';
        break;
      }
      const userId = randomUUID();
      let observation: AgentObservation;
      try {
        observation = await observeAgentCase(db, chat, c, new Date(), userId, guard);
      } finally {
        await removeEvaluationUsers(db, [userId]);
      }
      if (guard.stopped) break;
      checkpoint.observations.push(observation);
      session.completedCases += 1;
      update();
      const result = scoreAgentCase(c, observation);
      console.info(
        `  ${result.passed ? '✓' : '✗'} ${c.id} [${result.details.attribution}] ` +
          `${observation.requests.length} requests, ${guard.totalRequests} in this session`,
      );
    }
  } finally {
    network.restore();
    update();
  }

  const remaining = cases.length - checkpoint.observations.length;
  const fetched = Object.entries(network.counts).map(([host, n]) => `${host}: ${n}`);
  console.info(
    `Requests: ${guard.totalRequests} counted by the quota guard; seen on the network: ${fetched.join(', ') || 'none'}`,
  );
  const blocked = Object.entries(network.blocked).map(([host, n]) => `${host}: ${n}`);
  if (blocked.length > 0) console.info(`Blocked requests to other hosts: ${blocked.join(', ')}`);
  if (guard.stopped)
    console.info(
      `Stopped early: ${guard.stopped}${guard.stopDetail ? ` — ${guard.stopDetail}` : ''}`,
    );
  const total = checkpoint.sessions.reduce((sum, x) => sum + x.apiRequests, 0);
  console.info(`Requests in all sessions of this run: ${total}`);
  if (remaining > 0)
    console.info(`${remaining} cases remain. Run the same command again to continue.`);

  return {
    observations: checkpoint.observations,
    provenance: {
      sourceCommit: checkpoint.config['sourceCommit'],
      systemHash,
      fingerprint,
      sessions: checkpoint.sessions,
      totalApiRequests: total,
      thinkingLevel: 'provider default',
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

async function main() {
  const suite = flag('suite') ?? 'all';
  const dataset = flag('dataset') ?? 'regression';
  if (dataset !== 'all' && !(DATASET_SPLITS as readonly string[]).includes(dataset))
    throw new Error(`Unknown --dataset "${dataset}"; use regression, heldout or all`);
  const persist = !process.argv.includes('--no-save');
  const db = createDb();
  try {
    for (const split of DATASET_SPLITS) {
      if (dataset !== 'all' && dataset !== split) continue;
      if (suite === 'retrieval' || suite === 'all') await evaluateRetrieval(db, split, persist);
      if (suite === 'agent' || suite === 'all') await evaluateAgent(db, split, persist);
    }
  } finally {
    await db.$disconnect();
  }
  const minPass = flag('min-pass');
  if (minPass !== undefined) {
    const threshold = Number(minPass);
    const failing = passRates.filter((p) => p.rate < threshold);
    for (const p of failing)
      console.error(`✗ ${p.name} pass rate ${(p.rate * 100).toFixed(1)}% < ${threshold * 100}%`);
    if (failing.length > 0) process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
