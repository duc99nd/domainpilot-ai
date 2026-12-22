import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

let runs = 0;

function start(args: string[], env: Record<string, string> = {}, fake = 'fake-gemini') {
  const log = join(dir, `fetch-${(runs += 1)}.log`);
  let finish: (result: { code: number; output: string; hosts: string[] }) => void;
  const done = new Promise<Parameters<typeof finish>[0]>((resolve) => (finish = resolve));
  const child = execFile(
    process.execPath,
    ['--import', `./test/fixtures/${fake}.mjs`, '--import', 'tsx']
      .concat('src/evaluate-cli.ts', '--no-save')
      .concat(args),
    {
      cwd: EVALUATIONS,
      env: {
        ...process.env,
        DATABASE_URL: process.env['TEST_DATABASE_URL'],
        GOOGLE_API_KEY: 'not-a-real-key',
        // Set, so that a real key in .env is never loaded into a test.
        LLM_API_KEY: '',
        LLM_TIMEOUT_MS: '30000',
        EVALUATION_CHECKPOINT_DIR: dir,
        FETCH_LOG: log,
        ...env,
      },
    },
    (error, stdout, stderr) =>
      finish({
        code: typeof error?.code === 'number' ? error.code : error ? 1 : 0,
        output: stdout + stderr,
        hosts: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
      }),
  );
  return { child, done };
}

const run = (...args: Parameters<typeof start>) => start(...args).done;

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

describe('pnpm ai:evaluate with a paid gateway', () => {
  const HOST = 'gw.example';
  const KEY = 'gateway-key-0123456789';
  const GATEWAY = {
    GOOGLE_API_KEY: '',
    LLM_BASE_URL: `https://${HOST}/v1`,
    LLM_API_KEY: KEY,
    LLM_MODEL: 'some-model',
    LLM_API_PROTOCOL: 'responses',
    LLM_REASONING_EFFORT: 'none',
  };
  const PAID = ['--provider', 'openai-compatible', '--paid-gateway', HOST, ...LEXICAL];
  const startPaid = (args: string[], env: Record<string, string> = {}) =>
    start([...PAID, ...args], { ...GATEWAY, ...env }, 'fake-gateway');
  const pay = (...args: Parameters<typeof startPaid>) => startPaid(...args).done;
  const LEDGER = `ledger-${HOST}.jsonl`;
  const ledger = () =>
    readFileSync(join(dir, LEDGER), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  it('sends nothing without the explicit activation, the key, or an approval', async () => {
    const attempts = await Promise.all([
      run(['--provider', 'openai-compatible', '--smoke'], GATEWAY, 'fake-gateway'),
      pay(['--smoke'], { LLM_API_KEY: '' }),
      pay([]),
      pay(['--smoke'], { LLM_BASE_URL: 'http://gw.example/v1' }),
      run([...PAID.slice(0, 4), '--smoke', '--embeddings', 'openai'], GATEWAY, 'fake-gateway'),
    ]);
    const expected = [
      `--paid-gateway ${HOST}`,
      'LLM_API_KEY',
      '--full-run-approved',
      'https',
      'remote',
    ];
    for (const [i, result] of attempts.entries()) {
      expect(result.output).toContain(expected[i]);
      expect(result.code).toBe(1);
      expect(result.hosts).toEqual([]);
    }
  });

  it('runs the smoke cases within the budget and accounts for every request', async () => {
    const result = await pay(['--smoke']);
    const saved = checkpoint('regression')!;
    expect(saved.observations).toHaveLength(5);
    expect(result.hosts.length).toBeLessThanOrEqual(15);
    expect(new Set(result.hosts)).toEqual(new Set([HOST]));
    // The search finds a slot, so the booking case reaches the confirmation card.
    const booking = saved.observations.find((o) => o.id === 'a-book-vi-01')!;
    expect(booking.turns.at(-1)!.cards).toContain('confirmation');
    expect(booking.appointments).toBe(0);

    const lines = ledger();
    expect(lines.filter((l) => l['event'] === 'sent')).toHaveLength(result.hosts.length);
    const done = lines.filter((l) => l['event'] === 'done');
    expect(done).toHaveLength(result.hosts.length);
    expect(new Set(lines.map((l) => l['caseId']).filter(Boolean))).toEqual(
      new Set(saved.observations.map((o) => o.id)),
    );
    expect(result.output).toContain('reported cost unknown');
    expect(result.output + JSON.stringify([lines, saved])).not.toContain(KEY);

    // Finished cases are reused, and earlier requests still count, even with --restart.
    const again = await pay(['--smoke']);
    expect(again.hosts).toEqual([]);
    const restarted = await pay(['--smoke', '--restart']);
    expect(result.hosts.length + restarted.hosts.length).toBeLessThanOrEqual(15);
  }, 60_000);

  it.each([
    ['401 invalid_api_key', 'auth'],
    ['402 payment_required', 'insufficient_credit'],
    ['429 insufficient_quota', 'insufficient_credit'],
    ['429 rate_limit_exceeded', 'rate_limit'],
    ['404 model_not_found', 'invalid_request'],
    ['503 no_channel', 'provider_unavailable'],
  ])('stops after one request on %s', async (error, reason) => {
    const result = await pay(['--smoke'], { FAKE_ERROR: error });
    expect(result.hosts).toEqual([HOST]);
    expect(result.output).toContain(`Stopped early: ${reason}`);
    expect(result.output).not.toContain(KEY);
    expect(checkpoint('regression')!.observations).toHaveLength(0);
    expect(ledger()).toHaveLength(2);
  });

  it('stops when another model answers or tools are not supported', async () => {
    const other = await pay(['--smoke'], { FAKE_MODEL: 'cheaper-model' });
    expect(other.hosts).toEqual([HOST]);
    expect(other.output).toContain('Stopped early: unexpected_billing');
    rmSync(dir, { recursive: true });
    mkdirSync(dir);
    const noTools = await pay(['--smoke'], { FAKE_NO_TOOLS: '1' });
    expect(noTools.output).toContain('Stopped early: no_tool_calls');
    // The case itself is a finished, failed case and stays recorded.
    expect(checkpoint('regression')!.observations).toHaveLength(1);
  });

  it('continues with the full dataset after the smoke test', async () => {
    const smoke = await pay(['--smoke']);
    const approved = ['--full-run-approved', '--max-requests', String(smoke.hosts.length + 3)];
    const full = await pay(['--suite', 'agent', ...approved]);
    expect(full.hosts.length).toBeGreaterThan(0);
    expect(full.hosts.length).toBeLessThanOrEqual(3);
    expect(checkpoint('regression')!.observations.length).toBeGreaterThan(5);
  });

  const firstRequest = () =>
    vi.waitFor(() => expect(existsSync(join(dir, LEDGER))).toBe(true), {
      timeout: 20_000,
      interval: 20,
    });

  it('sends nothing while another paid run is active, and shares its budget afterwards', async () => {
    const first = startPaid(['--smoke'], { FAKE_DELAY_MS: '400' });
    await firstRequest();
    const others = await Promise.all([pay(['--smoke']), pay(['--smoke', '--restart'])]);
    expect(first.child.exitCode).toBeNull();
    for (const other of others) {
      expect(other.output).toContain('another paid evaluation of this gateway is running');
      expect(other.code).toBe(1);
      expect(other.hosts).toEqual([]);
    }
    const { hosts } = await first.done;
    expect(checkpoint('regression')!.observations).toHaveLength(5);

    const later = await pay(['--smoke', '--restart']);
    expect(hosts.length + later.hosts.length).toBeLessThanOrEqual(15);
    expect(ledger().filter((l) => l['event'] === 'sent')).toHaveLength(
      hosts.length + later.hosts.length,
    );
  }, 60_000);

  it('stays within the budget when several runs start at once', async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => pay(['--smoke'], { FAKE_DELAY_MS: '50' })),
    );
    const sent = results.flatMap((r) => r.hosts).length;
    expect(sent).toBeGreaterThan(0);
    expect(sent).toBeLessThanOrEqual(15);
    expect(ledger().filter((l) => l['event'] === 'sent')).toHaveLength(sent);
  }, 60_000);

  it('continues after a killed run, whose open request still counts', async () => {
    const killed = startPaid(['--smoke'], { FAKE_DELAY_MS: '60000' });
    await vi.waitFor(() => expect(checkpoint('regression')).not.toBeNull(), 20_000);
    killed.child.kill('SIGKILL');
    await killed.done;
    expect(checkpoint('regression')!.sessions).toMatchObject([{ apiRequests: 1 }]);

    const next = await pay(['--smoke']);
    expect(next.output).toContain('at most 14 more requests');
    expect(next.output).toContain('Gateway usage of earlier invocations: 1 requests');
    expect(next.output).toContain('1 requests were sent but have no recorded result');
    expect(next.output).toContain('a-search-vi-01 plan');
    expect(next.hosts.length).toBeLessThanOrEqual(14);
  }, 60_000);

  it('stops after one empty reply above the output limit', async () => {
    const result = await pay(['--smoke'], { FAKE_EMPTY: '1' });
    expect(result.hosts).toEqual([HOST]);
    expect(result.output).toContain('Stopped early: unexpected_billing');
    expect(result.output).toContain('600 output tokens, the limit was 512');
  });

  it('scores saved cases again when the budget is used up, without a key or a request', async () => {
    const first = await pay(['--smoke']);
    const lines = ledger();
    for (let i = first.hosts.length; i < 15; i += 1)
      lines.push({ event: 'sent', id: `x${i}`, run: 'x', at: '', caseId: null, purpose: 'plan' });
    writeFileSync(join(dir, LEDGER), lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
    const before = JSON.stringify([ledger(), checkpoint('regression')]);

    const refused = await pay(['--smoke']);
    expect(refused.output).toContain('Use --rescore');
    expect(refused.code).toBe(1);

    const args = ['--provider', 'openai-compatible', '--rescore', '--retrieval', 'lexical'];
    const rescored = await run(args, { ...GATEWAY, LLM_API_KEY: '' }, 'fake-gateway');
    expect(rescored.code).toBe(0);
    expect(rescored.output).toContain('Scoring 5 saved cases again');
    const score = /taskCompletionRate .*/;
    expect(rescored.output.match(score)![0]).toBe(first.output.match(score)![0]);
    expect([...refused.hosts, ...rescored.hosts]).toEqual([]);
    expect(JSON.stringify([ledger(), checkpoint('regression')])).toBe(before);
  });
});
