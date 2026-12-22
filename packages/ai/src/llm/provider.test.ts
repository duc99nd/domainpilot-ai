import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { modelTools } from '../agent/tool-runtime.js';
import { createHealthcareDomain } from '../domains/healthcare/index.js';

const { tools: TOOLS } = createHealthcareDomain({} as Parameters<typeof createHealthcareDomain>[0]);
import { classifyProviderError } from './errors.js';
import { EmptyReplyError, ProviderUnavailableError, createLlmProvider } from './provider.js';

/** The real LangChain Gemini adapter against a fake HTTP layer: no network, no key. */
interface Part {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args: unknown };
}

const requests: Array<{ url: string; body: { generationConfig: Record<string, unknown> } }> = [];

function respondWith(make: (streaming: boolean) => Response) {
  requests.length = 0;
  vi.stubGlobal('fetch', async (url: unknown, init: { body: string }) => {
    requests.push({ url: String(url), body: JSON.parse(init.body) });
    return make(String(url).includes('streamGenerateContent'));
  });
}

const payload = (parts: Part[], output: number, thoughts = 0) => ({
  candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
  usageMetadata: {
    promptTokenCount: 100,
    candidatesTokenCount: output,
    thoughtsTokenCount: thoughts,
    totalTokenCount: 100 + output + thoughts,
  },
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const sse = (chunks: unknown[]) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

const gemini = (model = 'gemini-3.5-flash-lite') =>
  createLlmProvider({
    provider: 'gemini',
    model,
    timeoutMs: 1000,
    maxRetries: 0,
    maxOutputTokens: 800,
    googleApiKey: 'not-a-real-key',
  });
const PLAN = { system: 'S', history: [], user: 'Find a dermatologist', tools: modelTools(TOOLS) };

async function readAll(stream: AsyncGenerator<string, unknown>) {
  let text = '';
  let next = await stream.next();
  while (!next.done) {
    text += next.value;
    next = await stream.next();
  }
  return { text, usage: next.value };
}

// Loaded on first use. On a busy machine that alone can take longer than one test may.
beforeAll(() => import('@langchain/google-genai'), 30_000);

afterEach(() => vi.unstubAllGlobals());

describe('Gemini adapter', () => {
  it('returns tool calls and counts thinking tokens as output', async () => {
    respondWith(() =>
      json(
        payload(
          [
            {
              functionCall: { name: 'searchProviders', args: { specialty: 'dermatology' } },
              thoughtSignature: 'sig',
            },
          ],
          5,
          7,
        ),
      ),
    );
    const result = await (await gemini()).plan(PLAN);
    expect(result.calls).toMatchObject([
      { name: 'searchProviders', args: { specialty: 'dermatology' } },
    ]);
    expect(result.usage).toMatchObject({
      inputTokens: 100,
      outputTokens: 12,
      finishReason: 'STOP',
    });
    expect(requests).toHaveLength(1);
  });

  it('keeps the visible text when the reply also contains thoughts', async () => {
    const parts: Part[] = [
      { text: 'internal reasoning', thought: true },
      { text: 'Which ' },
      { text: 'clinic?', thoughtSignature: 'sig' },
    ];
    respondWith((streaming) => (streaming ? sse([payload(parts, 3)]) : json(payload(parts, 3))));
    const provider = await gemini();
    expect((await provider.plan(PLAN)).text).toBe('Which clinic?');
    expect((await readAll(provider.stream({ system: 'S', prompt: 'P' }))).text).toBe(
      'Which clinic?',
    );
  });

  it('adds up the usage of a streamed answer', async () => {
    respondWith(() => sse([payload([{ text: 'One ' }], 2, 4), payload([{ text: 'two.' }], 9, 4)]));
    const { text, usage } = await readAll((await gemini()).stream({ system: 'S', prompt: 'P' }));
    expect(text).toBe('One two.');
    expect(usage).toMatchObject({ inputTokens: 100, outputTokens: 13, finishReason: 'STOP' });
  });

  it('treats a reply without text and tool calls as a failure, not as an answer', async () => {
    const full = payload([{ text: '' }], 0, 50);
    const empty = { ...full, candidates: [{ ...full.candidates[0], finishReason: 'MAX_TOKENS' }] };
    respondWith((streaming) => (streaming ? sse([empty]) : json(empty)));
    const provider = await gemini();
    for (const attempt of [
      () => provider.plan(PLAN),
      () => readAll(provider.stream({ system: 'S', prompt: 'P' })),
    ]) {
      const error = await attempt().then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(EmptyReplyError);
      expect((error as EmptyReplyError).usage).toMatchObject({
        outputTokens: 50,
        finishReason: 'MAX_TOKENS',
      });
      expect(classifyProviderError(error).kind).toBe('empty_reply');
    }
  });

  it('recognizes a blocked reply that has no content at all', async () => {
    const blocked = { candidates: [{ finishReason: 'SAFETY', index: 0 }] };
    respondWith((streaming) => (streaming ? sse([blocked]) : json(blocked)));
    const provider = await gemini();
    for (const attempt of [
      () => provider.plan(PLAN),
      () => readAll(provider.stream({ system: 'S', prompt: 'P' })),
    ]) {
      const error = await attempt().then(
        () => null,
        (e: unknown) => e,
      );
      expect(classifyProviderError(error).kind).toBe('empty_reply');
    }
  });

  it('sends only documented schema keywords, and still validates the full format', async () => {
    respondWith(() => json(payload([{ text: 'Hi?' }], 1)));
    await (await gemini()).plan(PLAN);
    expect(JSON.stringify(requests[0]!.body)).not.toContain('"format"');
    const input = { providerId: 'prov_a', rescheduleAppointmentId: 'not-a-uuid' };
    expect(TOOLS['getAvailableSlots']!.input.safeParse(input).error?.issues).toMatchObject([
      { path: ['rescheduleAppointmentId'] },
    ]);
  });

  it('sends the output limit, and no deprecated temperature to Gemini 3 and later', async () => {
    respondWith(() => json(payload([{ text: 'Hi?' }], 1)));
    await (await gemini()).plan(PLAN);
    await (await gemini('gemini-2.5-flash')).plan(PLAN);
    expect(requests[0]!.body.generationConfig).toMatchObject({ maxOutputTokens: 800 });
    expect(requests[0]!.body.generationConfig).not.toHaveProperty('temperature');
    expect(requests[1]!.body.generationConfig).toMatchObject({ temperature: 0 });
  });

  it('keeps the API key out of the URL', async () => {
    respondWith(() => json(payload([{ text: 'Hi?' }], 1)));
    await (await gemini()).plan(PLAN);
    expect(requests[0]!.url).not.toContain('not-a-real-key');
  });
});

describe('classifyProviderError', () => {
  const quota = (quotaId: string) => ({
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      message: 'You exceeded your current quota.',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: [{ quotaId }],
        },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '31.2s' },
      ],
    },
  });

  async function failure(body: unknown, status: number) {
    respondWith(() => json(body, status));
    const error: unknown = await (await gemini()).plan(PLAN).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(requests).toHaveLength(1);
    return classifyProviderError(error);
  }

  it('tells a per-minute limit from an exhausted daily quota', async () => {
    expect(
      await failure(quota('GenerateRequestsPerMinutePerProjectPerModel-FreeTier'), 429),
    ).toEqual({ kind: 'rate_limit', status: 429, dailyQuota: false, retryAfterMs: 31_200 });
    expect(
      await failure(quota('GenerateRequestsPerDayPerProjectPerModel-FreeTier'), 429),
    ).toMatchObject({ kind: 'rate_limit', dailyQuota: true });
  });

  it.each([
    [400, 'API key not valid. Please pass a valid API key.', 'auth'],
    [400, 'Invalid JSON payload received.', 'invalid_request'],
    [403, 'Permission denied', 'auth'],
    [503, 'The model is overloaded.', 'server'],
  ])('classifies HTTP %i (%s)', async (status, message, kind) => {
    expect((await failure({ error: { code: status, message } }, status)).kind).toBe(kind);
  });

  it('classifies timeouts, network failures and unknown errors', () => {
    expect(classifyProviderError(new DOMException('x', 'TimeoutError')).kind).toBe('timeout');
    expect(
      classifyProviderError(new ProviderUnavailableError('x', new TypeError('fetch failed'))).kind,
    ).toBe('network');
    expect(classifyProviderError(new Error('boom')).kind).toBe('other');
  });
});
