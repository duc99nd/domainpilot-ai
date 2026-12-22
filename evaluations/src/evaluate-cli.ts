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
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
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
import { runAgentCase, summarizeAgent, type AgentCaseResult } from './agent-suite.js';
import {
  DATASET_SPLITS,
  loadAgentDataset,
  loadRetrievalDataset,
  type DatasetSplit,
} from './datasets.js';
import { runRetrievalSuite } from './retrieval-suite.js';
import { db as createDb, embeddingProvider, env, flag } from './runtime.js';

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
}

const passRates: { name: string; rate: number }[] = [];

async function save(db: Database, run: RunRecord, persist: boolean) {
  const metrics = run.metrics as Record<string, unknown>;
  const rate = metrics['passRate'] ?? metrics['taskCompletionRate'];
  if (typeof rate === 'number' && run.split === 'regression')
    passRates.push({ name: `${run.suite}:${run.mode}`, rate });
  const split = run.split === 'heldout' ? '-heldout' : '';
  const file = `${RESULTS_DIR}${run.suite}${split}-${run.mode.replace(/[^\w.-]+/g, '_')}.json`;
  if (!persist) return `${file} (not written: --no-save)`;
  mkdirSync(RESULTS_DIR, { recursive: true });
  const payload = {
    suite: run.suite,
    mode: run.mode,
    category: run.category,
    datasetVersion: run.datasetVersion,
    description: run.description,
    caseCount: run.cases.length,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt.toISOString(),
    metrics: run.metrics,
    cases: run.cases,
  };
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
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

function printMetrics(title: string, metrics: Record<string, number | null>) {
  console.info(`\n${title}`);
  for (const [key, value] of Object.entries(metrics)) {
    const shown =
      value === null
        ? 'n/a'
        : /(Ms|Tokens|Cases|Turns)$|^k$/.test(key)
          ? String(value)
          : `${(value * 100).toFixed(1)}%`;
    console.info(`  ${key.padEnd(28)} ${shown}`);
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

async function evaluateAgent(db: Database, split: DatasetSplit, persist: boolean) {
  const dataset = loadAgentDataset(split);
  const providerName = (flag('provider') ?? 'mock') as LlmProviderName;
  const key =
    providerName === 'openai'
      ? env('OPENAI_API_KEY')
      : providerName === 'gemini'
        ? env('GOOGLE_API_KEY')
        : 'mock';
  if (!key) {
    console.info(
      `\nagent:${providerName} — not run (no API key configured; no results are reported)`,
    );
    return;
  }
  const provider = await createLlmProvider({
    provider: providerName,
    model: env('LLM_MODEL'),
    timeoutMs: Number(env('LLM_TIMEOUT_MS', '30000')),
    maxRetries: Number(env('LLM_MAX_RETRIES', '2')),
    maxOutputTokens: Number(env('LLM_MAX_OUTPUT_TOKENS', '800')),
    openaiApiKey: env('OPENAI_API_KEY'),
    googleApiKey: env('GOOGLE_API_KEY'),
  });
  const embeddings = await embeddingProvider(flag('embeddings'));
  const retriever = new KnowledgeRetriever(db, embeddings, { topK: 5, minVectorSimilarity: 0 });
  const retrievalMode = retriever.effectiveMode(
    RetrievalModeSchema.parse(env('RETRIEVAL_MODE', 'lexical')),
  );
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
      llmTimeoutMs: Number(env('LLM_TIMEOUT_MS', '30000')),
      retrievalMode,
      topK: 5,
    },
  );

  const startedAt = new Date();
  const now = new Date();
  const results: AgentCaseResult[] = [];
  const userIds: string[] = [];
  for (const c of dataset.cases) {
    const userId = randomUUID();
    userIds.push(userId);
    const result = await runAgentCase(db, chat, c, now, userId);
    results.push(result);
    if (!result.passed)
      console.info(`  ✗ ${c.id}: ${JSON.stringify(result.details.error ?? result.details.checks)}`);
  }
  const metrics = summarizeAgent(results, dataset.cases);
  const mode = provider.isMock ? 'mock' : `${provider.name}:${provider.model}`;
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
      cases: results,
      startedAt,
      finishedAt: new Date(),
    },
    persist,
  );
  const label = provider.isMock
    ? ' — deterministic mock pipeline, NOT language-model performance'
    : '';
  printMetrics(
    `agent:${mode} [${dataset.version}]${label} — ${dataset.cases.length} cases → ${file}`,
    metrics,
  );

  await removeEvaluationUsers(db, userIds);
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
