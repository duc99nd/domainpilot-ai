import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EmptyReplyError,
  ProviderUnavailableError,
  ScriptedProvider,
  type ScriptedPlan,
  type Usage,
} from '@careguide/ai';
import { RequestLedger } from './ledger.js';
import { QuotaGuard, RunStoppedError, installNetworkGuard, type QuotaOptions } from './quota.js';

/** Time passes only while the guard sleeps, so tests are instant and exact. */
function fakeClock() {
  const sleeps: number[] = [];
  let time = 0;
  return {
    sleeps,
    now: () => time,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
  };
}

function httpError(status: number, quotaId?: string, retryDelay?: string) {
  const errorDetails = [
    ...(quotaId ? [{ violations: [{ quotaId }] }] : []),
    ...(retryDelay ? [{ retryDelay }] : []),
  ];
  return new ProviderUnavailableError(
    'gemini planning failed',
    Object.assign(new Error(`HTTP ${status}`), { status, errorDetails }),
  );
}

const PLAN = { system: '', history: [], user: 'x', tools: [] };
const ANSWER = { system: '', prompt: 'x' };

function setup(
  plans: ScriptedPlan[],
  options: Partial<QuotaOptions> = {},
  answer?: string | Error,
) {
  const inner = new ScriptedProvider({ plans, answer });
  const clock = fakeClock();
  const guard = new QuotaGuard(
    inner,
    { requestsPerMinute: 6, maxRequests: 100, requestTimeoutMs: 1000, maxRetries: 2, ...options },
    clock,
  );
  return { inner, clock, guard };
}

async function readAll(stream: AsyncGenerator<string, unknown>) {
  let text = '';
  for await (const piece of stream) text += piece;
  return text;
}

describe('QuotaGuard', () => {
  it('spaces planning and answer requests evenly under one shared limit', async () => {
    const { guard, clock } = setup([{ text: 'hi' }]);
    await guard.plan(PLAN);
    await readAll(guard.stream(ANSWER));
    await guard.plan(PLAN);
    expect(clock.sleeps).toEqual([10_000, 10_000]);
    expect(guard.totalRequests).toBe(3);
  });

  it('reports each request with its tokens, and the waiting time separately', async () => {
    const { guard } = setup([{ text: 'hi' }]);
    await guard.plan(PLAN);
    await readAll(guard.stream(ANSWER));
    expect(guard.take()).toMatchObject({
      waitedMs: 10_000,
      requests: [
        {
          purpose: 'plan',
          outcome: 'ok',
          latencyMs: 0,
          inputTokens: 100,
          outputTokens: 10,
          finishReason: null,
        },
        {
          purpose: 'answer',
          outcome: 'ok',
          latencyMs: 0,
          inputTokens: 200,
          outputTokens: 20,
          finishReason: null,
        },
      ],
    });
    expect(guard.take()).toEqual({ waitedMs: 0, requests: [] });
  });

  it('never sends more requests than the budget allows', async () => {
    const { guard, inner } = setup([{ text: 'hi' }], { maxRequests: 2 });
    await guard.plan(PLAN);
    await guard.plan(PLAN);
    await expect(guard.plan(PLAN)).rejects.toThrow(RunStoppedError);
    await expect(readAll(guard.stream(ANSWER))).rejects.toThrow('request_budget');
    expect(inner.planRequests).toHaveLength(2);
    expect(inner.answerRequests).toHaveLength(0);
  });

  it('waits as long as the provider asks before it retries a rate limit', async () => {
    const { guard, clock } = setup([httpError(429, 'PerMinute', '31s'), { text: 'hi' }]);
    expect((await guard.plan(PLAN)).text).toBe('hi');
    expect(clock.sleeps).toEqual([31_000]);
    expect(guard.take().requests.map((r) => r.outcome)).toEqual(['rate_limit', 'ok']);
    expect(guard.stopped).toBeNull();
  });

  it('stops at once when the daily quota is used up', async () => {
    const { guard, inner } = setup([httpError(429, 'GenerateRequestsPerDay-FreeTier', '20s')]);
    await expect(guard.plan(PLAN)).rejects.toThrow('daily_quota');
    await expect(guard.plan(PLAN)).rejects.toThrow('daily_quota');
    expect(inner.planRequests).toHaveLength(1);
    expect(guard.stopped).toBe('daily_quota');
  });

  it('gives up after a bounded number of retries', async () => {
    const limited = setup([httpError(429, 'PerMinute')]);
    await expect(limited.guard.plan(PLAN)).rejects.toThrow('rate_limit');
    expect(limited.inner.planRequests).toHaveLength(3);
    expect(limited.guard.stopped).toBe('rate_limit');

    // An overloaded server is the provider's failure: the case is scored and the run goes on.
    const overloaded = setup([httpError(503)]);
    await expect(overloaded.guard.plan(PLAN)).rejects.toThrow(ProviderUnavailableError);
    expect(overloaded.inner.planRequests).toHaveLength(3);
    expect(overloaded.guard.stopped).toBeNull();
  });

  it('does not wait for hours: a long delay ends the run', async () => {
    const { guard, clock } = setup([httpError(429, 'PerMinute', '3600s')]);
    await expect(guard.plan(PLAN)).rejects.toThrow('rate_limit');
    expect(clock.sleeps).toEqual([]);
  });

  it.each([
    [403, 'auth'],
    [400, 'invalid_request'],
  ])('stops on HTTP %i, which would fail every case alike', async (status, reason) => {
    const { guard, inner } = setup([httpError(status)]);
    await expect(guard.plan(PLAN)).rejects.toThrow(reason);
    expect(inner.planRequests).toHaveLength(1);
  });

  it('explains why it stopped, without repeating a key', async () => {
    const key = 'not-a-real-key-1'.repeat(3);
    const message = `Unknown field for key ${key}, GenerateRequestsPerDayPerProjectPerModel-FreeTier`;
    const cause = Object.assign(new Error(message), { status: 400 });
    const { guard } = setup([new ProviderUnavailableError('gemini planning failed', cause)]);
    await expect(guard.plan(PLAN)).rejects.toThrow('invalid_request');
    expect(guard.stopDetail).toContain('HTTP 400: Unknown field');
    expect(guard.stopDetail).toContain('PerModel-FreeTier');
    expect(guard.stopDetail).not.toContain('not-a-real-key');
  });

  it('blames the case, not the setup, for a rejection after a success', async () => {
    const { guard } = setup([{ text: 'hi' }, httpError(400)]);
    await guard.plan(PLAN);
    await expect(guard.plan(PLAN)).rejects.toThrow(ProviderUnavailableError);
    expect(guard.stopped).toBeNull();
    const resumed = setup([httpError(400)]).guard;
    resumed.markSetupVerified();
    await expect(resumed.plan(PLAN)).rejects.toThrow(ProviderUnavailableError);
    expect(resumed.stopped).toBeNull();
  });

  it('counts a slow request as a timeout and does not repeat it', async () => {
    const { guard, inner } = setup([{ text: 'hi' }], { requestTimeoutMs: 5 });
    const plan = vi.spyOn(inner, 'plan').mockImplementation(
      (input) =>
        new Promise((_, reject) => {
          (input as { signal?: AbortSignal }).signal!.addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
        }),
    );
    await expect(guard.plan(PLAN)).rejects.toThrow(ProviderUnavailableError);
    expect(plan).toHaveBeenCalledTimes(1);
    expect(guard.take().requests).toMatchObject([{ outcome: 'timeout' }]);
  });

  it('does not repeat an answer that was already partly shown', async () => {
    const { guard, inner } = setup([{}]);
    let calls = 0;
    vi.spyOn(inner, 'stream').mockImplementation(async function* () {
      calls += 1;
      yield 'Parking is ';
      throw httpError(503);
    });
    await expect(readAll(guard.stream(ANSWER))).rejects.toThrow(ProviderUnavailableError);
    expect(calls).toBe(1);
  });
});

describe('QuotaGuard for a provider that charges', () => {
  const dir = mkdtempSync(join(tmpdir(), 'careguide-ledger-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let ledger: RequestLedger;
  beforeEach(() => {
    ledger = RequestLedger.open(join(dir, `${Math.random()}.jsonl`));
  });
  afterEach(() => ledger.close());
  const SECRET = 'short-key';
  const paid = (plans: ScriptedPlan[], options: Partial<QuotaOptions> = {}) =>
    setup(plans, {
      strictBilling: true,
      maxRetries: 0,
      maxOutputTokens: 512,
      ledger,
      secrets: [SECRET],
      ...options,
    });
  const reply = (usage: Partial<Usage>) => ({
    calls: [{ id: '1', name: 'searchProviders', args: {} }],
    text: '',
    usage: { inputTokens: 100, outputTokens: 10, model: 'scripted-test-double', ...usage },
  });

  it.each([
    [402, '', 'insufficient_credit'],
    [429, 'insufficient_quota', 'insufficient_credit'],
    [429, 'rate_limit_exceeded', 'rate_limit'],
    [401, '', 'auth'],
    [404, 'model_not_found', 'invalid_request'],
    [503, 'no_channel', 'provider_unavailable'],
  ])('stops after one request on HTTP %i %s', async (status, code, reason) => {
    const cause = Object.assign(new Error('refused'), { status, code });
    const { guard, inner } = paid([new ProviderUnavailableError('planning failed', cause)]);
    await expect(guard.plan(PLAN)).rejects.toThrow(RunStoppedError);
    await expect(guard.plan(PLAN)).rejects.toThrow(RunStoppedError);
    expect(guard.stopped).toBe(reason);
    expect(inner.planRequests).toHaveLength(1);
    expect(ledger.sent).toBe(1);
  });

  it('stops on a rejected request even after a success', async () => {
    const { guard } = paid([{ text: 'hi' }, httpError(400)]);
    await guard.plan(PLAN);
    await expect(guard.plan(PLAN)).rejects.toThrow('invalid_request');
  });

  it('leaves a server error after a success to its case, without a retry', async () => {
    const { guard, inner } = paid([{ text: 'hi' }, httpError(500)]);
    await guard.plan(PLAN);
    await expect(guard.plan(PLAN)).rejects.toThrow(ProviderUnavailableError);
    expect(guard.stopped).toBeNull();
    expect(inner.planRequests).toHaveLength(2);
  });

  it.each([
    [{ model: 'another-model' }, 'came from another-model'],
    [{ inputTokens: null, outputTokens: null }, 'no token counts'],
    [{ outputTokens: 513 }, 'limit was 512'],
  ])('stops when the reply is not what was agreed: %o', async (usage, detail) => {
    const { guard, inner } = paid([{ text: 'hi' }]);
    vi.spyOn(inner, 'plan').mockResolvedValue(reply(usage));
    await expect(guard.plan(PLAN)).rejects.toThrow('unexpected_billing');
    expect(guard.stopDetail).toContain(detail);
    // The request was paid, so it is recorded once and as answered.
    expect(ledger.requests.map((r) => ({ caseId: r.caseId, ...r.result }))).toMatchObject([
      { outcome: 'ok' },
    ]);
    expect(ledger.sent).toBe(1);
  });

  it('accepts a dated snapshot of the requested model', async () => {
    const { guard, inner } = paid([{ text: 'hi' }]);
    vi.spyOn(inner, 'plan').mockResolvedValue(reply({ model: 'scripted-test-double-2026-02-16' }));
    await guard.plan(PLAN);
    expect(guard.stopped).toBeNull();
  });

  it('records details of every request with its case', async () => {
    const { guard, inner } = paid([{ text: 'hi' }]);
    vi.spyOn(inner, 'plan').mockResolvedValue(
      reply({ cachedInputTokens: 64, reasoningTokens: 3, finishReason: 'completed' }),
    );
    guard.caseId = 'a-kb-en-01';
    await guard.plan(PLAN);
    await expect(readAll(guard.stream(ANSWER))).resolves.toBeTruthy();
    expect(ledger.requests.map((r) => ({ caseId: r.caseId, ...r.result }))).toMatchObject([
      {
        caseId: 'a-kb-en-01',
        purpose: 'plan',
        toolCalls: ['searchProviders'],
        requestedModel: 'scripted-test-double',
        returnedModel: 'scripted-test-double',
        inputTokens: 100,
        cachedInputTokens: 64,
        reasoningTokens: 3,
        ttftMs: null,
        reportedCost: null,
      },
      { caseId: 'a-kb-en-01', purpose: 'answer', ttftMs: 0 },
    ]);
  });

  /** What the adapter does with a reply that has neither text nor a tool call. */
  const emptyReply = (usage: Partial<Usage>) =>
    new EmptyReplyError('gateway', {
      inputTokens: 100,
      outputTokens: 10,
      model: 'scripted-test-double',
      finishReason: 'max_output_tokens',
      ...usage,
    });

  it.each([
    [{ model: 'another-model', outputTokens: 600 }, 'came from another-model'],
    [{ outputTokens: 600 }, 'limit was 512'],
    [{ inputTokens: null, outputTokens: null }, 'no token counts'],
    [{ inputTokens: 0, outputTokens: 0 }, 'no token counts'],
  ])('stops when an empty reply is not what was agreed: %o', async (usage, detail) => {
    const { guard, inner } = paid([emptyReply(usage), { text: 'never asked' }]);
    await expect(guard.plan(PLAN)).rejects.toThrow('unexpected_billing');
    await expect(guard.plan(PLAN)).rejects.toThrow(RunStoppedError);
    expect(guard.stopDetail).toContain(detail);
    expect(inner.planRequests).toHaveLength(1);
    expect(ledger.requests).toMatchObject([{ result: { outcome: 'empty_reply' } }]);
  });

  it('checks an empty answer like an empty plan', async () => {
    const { guard, inner } = paid([{ text: 'hi' }]);
    // eslint-disable-next-line require-yield
    vi.spyOn(inner, 'stream').mockImplementation(async function* () {
      throw emptyReply({ outputTokens: 600 });
    });
    await expect(readAll(guard.stream(ANSWER))).rejects.toThrow('unexpected_billing');
  });

  it('leaves an empty reply within the limits to its case', async () => {
    const { guard } = paid([emptyReply({ outputTokens: 512 }), { text: 'hi' }]);
    await expect(guard.plan(PLAN)).rejects.toThrow(EmptyReplyError);
    await guard.plan(PLAN);
    expect(guard.stopped).toBeNull();
  });

  it('stops when a reply breaks off, because its token counts are lost', async () => {
    const { guard, inner } = paid([{ text: 'hi' }]);
    await guard.plan(PLAN);
    vi.spyOn(inner, 'stream').mockImplementation(async function* () {
      yield 'Part of an';
      throw new ProviderUnavailableError('generation failed', new TypeError('terminated'));
    });
    await expect(readAll(guard.stream(ANSWER))).rejects.toThrow('unexpected_billing');
    expect(ledger.sent).toBe(2);
  });

  it('never prints the key, however short', async () => {
    const cause = Object.assign(new Error(`Incorrect key ${SECRET}`), { status: 401 });
    const { guard } = paid([new ProviderUnavailableError('planning failed', cause)]);
    await expect(guard.plan(PLAN)).rejects.toThrow('auth');
    expect(guard.stopDetail).toContain('[redacted]');
    expect(guard.stopDetail).not.toContain(SECRET);
  });
});

describe('installNetworkGuard', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('counts allowed hosts and blocks every other one', async () => {
    const reached: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      reached.push(url);
      return new Response('ok');
    });
    const guard = installNetworkGuard(['generativelanguage.googleapis.com']);
    await fetch('https://generativelanguage.googleapis.com/v1beta/x');
    await expect(fetch('https://api.smith.langchain.com/runs')).rejects.toThrow('Blocked');
    guard.restore();
    expect(reached).toHaveLength(1);
    expect(guard.counts).toEqual({ 'generativelanguage.googleapis.com': 1 });
    expect(guard.blocked).toEqual({ 'api.smith.langchain.com': 1 });
  });
});
