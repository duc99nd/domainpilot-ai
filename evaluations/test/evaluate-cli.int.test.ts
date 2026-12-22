import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ingestKnowledgeBase } from '@careguide/ai';
import { createPrismaClient } from '@careguide/database';
import type { Checkpoint } from '../src/checkpoint.js';

/**
 * Runs the real CLI in its own process against the test database. The process
 * starts with a fake `fetch`, so no request can leave the machine.
 */
const EVALUATIONS = fileURLToPath(new URL('../', import.meta.url));
const GEMINI = 'generativelanguage.googleapis.com';
const LIVE = ['--provider', 'gemini', '--billing-confirmed'];
/** Lexical retrieval needs no local model, which CI does not download. */
const LEXICAL = ['--embeddings', 'none', '--retrieval', 'lexical', '--rpm', '60000'];
/** One case per dataset split; each takes one planning and one answer request. */
const TWO_SPLITS = ['--dataset', 'all', '--cases', 'a-kb-en-01,ha-knowledge-en-01'];

let dir: string;

beforeAll(async () => {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url || !url.includes('_test')) throw new Error('Integration tests need TEST_DATABASE_URL');
  const db = createPrismaClient(url);
  const root = fileURLToPath(new URL('../../data/knowledge-base', import.meta.url));
  await ingestKnowledgeBase(db, { root, embeddings: null, chunkSize: 700, overlap: 100 });
  await db.$disconnect();
}, 60_000);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'careguide-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}) {
  const log = join(dir, 'fetch.log');
  rmSync(log, { force: true });
  return new Promise<{ code: number; output: string; hosts: string[] }>((resolve) => {
    execFile(
      process.execPath,
      ['--import', './test/fixtures/fake-gemini.mjs', '--import', 'tsx']
        .concat('src/evaluate-cli.ts', '--no-save')
        .concat(args),
      {
        cwd: EVALUATIONS,
        env: {
          ...process.env,
          DATABASE_URL: process.env['TEST_DATABASE_URL'],
          GOOGLE_API_KEY: 'not-a-real-key',
          LLM_TIMEOUT_MS: '30000',
          EVALUATION_CHECKPOINT_DIR: dir,
          FETCH_LOG: log,
          ...env,
        },
      },
      (error, stdout, stderr) =>
        resolve({
          code: typeof error?.code === 'number' ? error.code : error ? 1 : 0,
          output: stdout + stderr,
          hosts: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
        }),
    );
  });
}

const checkpoint = (split: string) => {
  const file = readdirSync(dir).find((name) => name.startsWith(`agent-${split}-`));
  return file ? (JSON.parse(readFileSync(join(dir, file), 'utf8')) as Checkpoint) : null;
};

describe('pnpm ai:evaluate with a live provider', () => {
  it.each([
    ['no confirmation', ['--provider', 'gemini'], {}, '--billing-confirmed'],
    ['a refusal', ['--provider', 'gemini', '--billing-confirmed', 'false'], {}, 'switch'],
    ['remote embeddings', [...LIVE, '--embeddings', 'gemini'], {}, 'remote embedding API'],
    [
      'remote embeddings from .env, without a live model',
      ['--suite', 'retrieval'],
      { EMBEDDING_PROVIDER: 'gemini' },
      'remote embedding API',
    ],
    ['a paid provider', ['--provider', 'openai', '--billing-confirmed'], {}, 'free-tier mode'],
  ])('sends nothing with %s', async (_, args, env, message) => {
    const result = await run(args, env);
    expect(result.output).toContain(message);
    expect(result.code).toBe(1);
    expect(result.hosts).toEqual([]);
  });

  it('stops before any request when the local model is not cached', async () => {
    const result = await run([...LIVE, '--smoke'], { EMBEDDING_MODEL: 'example/not-cached' });
    expect(result.output).toContain('not in the cache');
    expect(result.code).toBe(1);
    expect(result.hosts).toEqual([]);
  });

  it('shares one request budget across dataset splits', async () => {
    // Enough for one case. A budget per split would let the second case run as well.
    const first = await run([...LIVE, ...LEXICAL, ...TWO_SPLITS, '--max-requests', '3']);
    expect(first.hosts).toEqual([GEMINI, GEMINI]);
    expect(first.output).toContain('Stopped early: request_budget');
    expect(checkpoint('regression')!.observations).toHaveLength(1);
    expect(checkpoint('heldout')?.observations ?? []).toHaveLength(0);

    // The next invocation skips the finished case and counts requests per dataset.
    const second = await run([...LIVE, ...LEXICAL, ...TWO_SPLITS, '--max-requests', '3']);
    expect(second.hosts).toEqual([GEMINI, GEMINI]);
    expect(checkpoint('heldout')!.observations).toHaveLength(1);
    expect(checkpoint('regression')!.sessions.map((s) => s.apiRequests)).toEqual([2, 0]);
    expect(checkpoint('heldout')!.sessions.at(-1)!.apiRequests).toBe(2);
  });

  it('ends the whole evaluation when the daily quota is used up', async () => {
    const result = await run([...LIVE, ...LEXICAL, ...TWO_SPLITS], { FAKE_DAILY_QUOTA: '1' });
    // One success, one rejection; no retry and no request for the second dataset.
    expect(result.hosts).toEqual([GEMINI, GEMINI]);
    expect(result.output).toContain('Stopped early: daily_quota');
    expect(result.output).toContain('The heldout dataset was not started');
    expect(checkpoint('regression')!.observations).toHaveLength(0);
    expect(checkpoint('heldout')).toBeNull();
  });

  it('does not continue a run with another timeout', async () => {
    const args = [...LIVE, ...LEXICAL, '--suite', 'agent', '--cases', 'a-kb-en-01'];
    expect((await run(args)).code).toBe(0);
    const changed = await run(args, { LLM_TIMEOUT_MS: '60000' });
    expect(changed.output).toContain('requestTimeoutMs: 30000 → 60000');
    expect(changed.code).toBe(1);
    expect(changed.hosts).toEqual([]);
  });

  it('runs the five smoke cases, each with the model', async () => {
    const result = await run([...LIVE, ...LEXICAL, '--smoke']);
    const saved = checkpoint('regression')!;
    expect(saved.observations.map((o) => o.id).sort()).toEqual([
      'a-book-vi-01',
      'a-kb-en-01',
      'a-refine-vi-01',
      'a-search-vi-01',
      'a-unans-vi-01',
    ]);
    for (const observation of saved.observations)
      expect(observation.requests.length).toBeGreaterThan(0);
    expect(result.output).toContain('PARTIAL RUN');
    expect(new Set(result.hosts)).toEqual(new Set([GEMINI]));
    expect(result.output).toContain(`${GEMINI}: ${result.hosts.length}`);
  });
});
