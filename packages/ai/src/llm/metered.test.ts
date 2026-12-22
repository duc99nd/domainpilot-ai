import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PROVIDER_CATALOG,
  catalogRoute,
  isPriceCurrent,
  nanoFromUsd,
  nanoPerToken,
} from './catalog.js';
import { createExternalProvider } from './external.js';
import {
  CallRefusedError,
  DEFAULT_CALL_LIMITS,
  MeteredTransport,
  estimateTokens,
  isSameModel,
  maxRequestBytes,
  worstCaseNano,
  type CallGate,
  type CallResult,
} from './metered.js';

const ROUTE = catalogRoute('openrouter', 'openai/gpt-6-luna')!;
const OPENAI = catalogRoute('openai', 'gpt-6-luna')!;
const KEY = 'sk-fake-key';

function gate(overrides: Partial<CallGate> = {}) {
  const log: Array<string | CallResult> = [];
  const reserved: number[] = [];
  const value: CallGate = {
    reserve: async ({ reserveNano }) => {
      reserved.push(reserveNano);
      log.push('reserve');
      return 't1';
    },
    release: async () => void log.push('release'),
    settle: async (_ticket, result) => void log.push(result),
    ...overrides,
  };
  return { value, log, reserved };
}

function upstream(make: () => Response | Promise<Response>) {
  const sent: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
  vi.stubGlobal('fetch', async (url: unknown, init: RequestInit) => {
    sent.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
    init.signal?.throwIfAborted();
    return make();
  });
  return sent;
}

const USAGE = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cost: 0.0000151 };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const body = (extra: object = {}) =>
  JSON.stringify({ model: ROUTE.model, messages: [{ role: 'user', content: 'Hi' }], ...extra });
const post = (transport: MeteredTransport, text = body(), url = ROUTE.chatUrl) =>
  transport.fetch(url, { method: 'POST', body: text });

beforeAll(() => import('@langchain/openai'), 30_000);
afterEach(() => vi.unstubAllGlobals());

describe('catalog', () => {
  it('uses fixed https addresses, whole prices and one upstream per OpenRouter model', () => {
    for (const provider of PROVIDER_CATALOG)
      for (const model of provider.models) {
        const route = catalogRoute(provider.id, model.id)!;
        for (const url of [route.chatUrl, provider.keyCheckUrl, provider.revokeUrl])
          expect(new URL(url).protocol).toBe('https:');
        expect(Number.isInteger(route.inputNanoPerToken)).toBe(true);
        expect(route.inputNanoPerToken).toBeGreaterThan(0);
        if (provider.id === 'openrouter')
          expect(route.body).toMatchObject({
            provider: { allow_fallbacks: false, max_price: expect.anything() },
          });
      }
    expect(catalogRoute('openrouter', 'openai/gpt-6-astra')).toBeNull();
    expect(catalogRoute('elsewhere', ROUTE.model)).toBeNull();
  });

  it('rounds prices and amounts up to whole nano-dollars', () => {
    expect(nanoPerToken(0.125)).toBe(125);
    expect(nanoPerToken(0.0001)).toBe(1);
    expect(nanoPerToken(0.1)).toBe(100);
    expect(nanoFromUsd(0.0000000001)).toBe(1);
    expect(nanoFromUsd(0.00012)).toBe(120_000);
  });

  it('distrusts a price that nobody has reviewed for 90 days', () => {
    const at = (date: string) => isPriceCurrent({ priceReviewedOn: '2026-12-22' }, new Date(date));
    expect(at('2026-12-22T08:00:00Z')).toBe(true);
    expect(at('2027-03-22T00:00:00Z')).toBe(true);
    expect(at('2027-03-23T00:00:00Z')).toBe(false);
    expect(isPriceCurrent({ priceReviewedOn: 'soon' }, new Date())).toBe(false);
  });
});

describe('metered transport', () => {
  it('sends a rebuilt request and settles the reported cost', async () => {
    const sent = upstream(() => json({ model: ROUTE.model, choices: [], usage: USAGE }));
    const g = gate();
    const transport = new MeteredTransport({ route: ROUTE, gate: g.value, credential: () => KEY });
    await post(
      transport,
      body({ max_tokens: 9999, n: 5, models: ['x'], plugins: [{ id: 'web' }], temperature: 1 }),
    );
    expect(sent[0]!.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(sent[0]!.init).toMatchObject({
      redirect: 'error',
      headers: { authorization: `Bearer ${KEY}` },
    });
    expect(Object.keys(sent[0]!.body).sort()).toEqual([
      'max_tokens',
      'messages',
      'model',
      'provider',
      'reasoning',
    ]);
    expect(sent[0]!.body['max_tokens']).toBe(512);
    expect(g.log).toEqual([
      'reserve',
      { kind: 'metered', inputTokens: 100, outputTokens: 10, costNano: 15_100 },
    ]);
    // One token per byte is more than any tokenizer produces.
    const bytes = Buffer.byteLength(String(sent[0]!.init.body));
    expect(g.reserved[0]).toBe((bytes + 256) * 125 + 512 * 500);
    expect(transport).toMatchObject({ sent: 1, costNano: 15_100 });
  });

  it('computes the cost from tokens for a provider that reports none', async () => {
    upstream(() =>
      json({
        model: 'gpt-6-luna-2026-10-01',
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 150 },
      }),
    );
    const g = gate();
    const transport = new MeteredTransport({ route: OPENAI, gate: g.value, credential: () => KEY });
    await post(transport, JSON.stringify({ model: 'gpt-6-luna', messages: [] }), OPENAI.chatUrl);
    // 40 tokens appear only in the total: hidden reasoning, billed as output.
    expect(g.log[1]).toEqual({
      kind: 'metered',
      inputTokens: 100,
      outputTokens: 50,
      costNano: 100 * 125 + 50 * 500,
    });
  });

  it.each([
    ['another address', body(), 'https://evil.example/v1/chat/completions'],
    ['another path', body(), 'https://openrouter.ai/api/v1/images'],
    ['another model', body({ model: 'openai/gpt-6-astra' }), ROUTE.chatUrl],
    ['a tool of the provider', body({ tools: [{ type: 'web_search' }] }), ROUTE.chatUrl],
  ])('blocks a request for %s before any reservation', async (_, text, url) => {
    const sent = upstream(() => json({}));
    const g = gate();
    const transport = new MeteredTransport({ route: ROUTE, gate: g.value, credential: () => KEY });
    await expect(post(transport, text, url)).rejects.toThrow(/Blocked/);
    expect(sent).toHaveLength(0);
    expect(g.log).toEqual([]);
    expect(transport.refusal).not.toBeNull();
  });

  it('refuses a prompt above the limit, and bounds the bytes of one below it', async () => {
    const sent = upstream(() => json({ usage: USAGE }));
    const g = gate();
    const transport = new MeteredTransport({ route: ROUTE, gate: g.value, credential: () => KEY });
    await expect(
      post(transport, body({ messages: [{ role: 'user', content: 'x '.repeat(6200) }] })),
    ).rejects.toThrow('PROMPT_TOO_LARGE');
    expect(transport.isTooLarge()).toBe(true);
    expect([sent.length, g.log.length]).toEqual([0, 0]);
    // The most bytes that pass: emoji of four bytes that count as one token each.
    await post(transport, body({ messages: [{ role: 'user', content: '😀'.repeat(3700) }] }));
    const max = worstCaseNano(ROUTE, maxRequestBytes(DEFAULT_CALL_LIMITS.maxInputTokens));
    expect(g.reserved[0]).toBeLessThanOrEqual(max);
    expect(estimateTokens('ăâđ')).toBe(3);
  });

  it('gives the reservation back only when nothing was sent', async () => {
    const sent = upstream(() => json({ usage: USAGE }));
    const abort = new AbortController();
    const cancelled = gate({
      reserve: async () => {
        abort.abort();
        return 't1';
      },
    });
    const first = new MeteredTransport({
      route: ROUTE,
      gate: cancelled.value,
      credential: () => KEY,
    });
    await expect(
      first.fetch(ROUTE.chatUrl, { method: 'POST', body: body(), signal: abort.signal }),
    ).rejects.toThrow();
    expect(cancelled.log).toEqual(['release']);

    const g = gate();
    const second = new MeteredTransport({
      route: ROUTE,
      gate: g.value,
      credential: () => {
        throw new CallRefusedError('BYOK_NOT_CONNECTED');
      },
    });
    await expect(post(second)).rejects.toThrow('BYOK_NOT_CONNECTED');
    expect(g.log).toEqual(['reserve', 'release']);
    expect(sent).toHaveLength(0);
    expect(second.sent).toBe(0);
  });

  it('sends nothing when the ledger cannot be written', async () => {
    const sent = upstream(() => json({ usage: USAGE }));
    const g = gate({ reserve: () => Promise.reject(new Error('connection lost')) });
    const transport = new MeteredTransport({ route: ROUTE, gate: g.value, credential: () => KEY });
    await expect(post(transport)).rejects.toThrow();
    expect(transport.refusal?.code).toBe('AI_STORE_UNAVAILABLE');
    expect(sent).toHaveLength(0);
  });

  it('sends at most three requests per turn', async () => {
    const sent = upstream(() => json({ usage: USAGE }));
    const transport = new MeteredTransport({
      route: ROUTE,
      gate: gate().value,
      credential: () => KEY,
    });
    for (let i = 0; i < 3; i++) await post(transport);
    await expect(post(transport)).rejects.toThrow();
    expect(sent).toHaveLength(3);
  });

  it('repeats no text of the provider, which may contain the credential', async () => {
    upstream(() => json({ error: { message: `bad key ${KEY}`, code: 'invalid_api_key' } }, 401));
    const g = gate();
    const transport = new MeteredTransport({ route: ROUTE, gate: g.value, credential: () => KEY });
    const reply = await post(transport);
    expect(reply.status).toBe(401);
    expect(await reply.text()).not.toContain(KEY);
    expect(g.log[1]).toMatchObject({ kind: 'unknown', reason: 'auth' });
    expect(transport.costNano).toBeNull();
  });

  it('settles a stream once, also when nobody reads it to the end', async () => {
    const events = [{ model: ROUTE.model }, { model: ROUTE.model }, { usage: USAGE }];
    const stream = () =>
      new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n');
    upstream(stream);
    const full = gate();
    const a = new MeteredTransport({ route: ROUTE, gate: full.value, credential: () => KEY });
    await (await post(a, body({ stream: true }))).text();
    expect(full.log).toMatchObject(['reserve', { kind: 'metered', costNano: 15_100 }]);

    upstream(
      () =>
        new Response(
          new ReadableStream({
            pull: (c) => c.enqueue(new TextEncoder().encode('data: {"choices":[]}\n\n')),
          }),
        ),
    );
    const cut = gate();
    const b = new MeteredTransport({ route: ROUTE, gate: cut.value, credential: () => KEY });
    const reader = (await post(b, body({ stream: true }))).body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(cut.log).toMatchObject(['reserve', { kind: 'unknown', reason: 'cancelled' }]);
  });

  it('accepts dated snapshots of the model and nothing else', () => {
    const same = (actual: string) => isSameModel('openai/gpt-6-luna', actual);
    expect(same('openai/gpt-6-luna')).toBe(true);
    expect(same('openai/gpt-6-luna-2026-10-07')).toBe(true);
    expect(same('openai/gpt-6-luna-20261007')).toBe(true);
    expect(same('openai/gpt-6-luna-pro')).toBe(false);
    expect(same('openai/gpt-6-astra')).toBe(false);
  });
});

describe('external provider', () => {
  it('drops the oldest messages until the request fits', async () => {
    const sent = upstream(() =>
      json({
        model: ROUTE.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' } }],
        usage: USAGE,
      }),
    );
    const g = gate();
    const { provider, transport } = await createExternalProvider({
      route: ROUTE,
      gate: g.value,
      credential: () => KEY,
      timeoutMs: 1000,
    });
    const history = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 ? ('assistant' as const) : ('user' as const),
      content: `${i} ${'ơ'.repeat(490)}`,
    }));
    const { text } = await provider.plan({ system: 'S', history, user: 'Newest', tools: [] });
    expect(text).toBe('Hello');
    expect(sent).toHaveLength(1);
    const messages = sent[0]!.body['messages'] as Array<{ content: string }>;
    expect(messages.at(-1)!.content).toBe('Newest');
    expect(messages.length).toBeLessThan(14);
    expect(messages.at(-2)!.content).toMatch(/^11 /);
    expect(transport.sent).toBe(1);
    expect(JSON.stringify(sent[0]!.body)).not.toContain('set-by-the-transport');
  });
});
