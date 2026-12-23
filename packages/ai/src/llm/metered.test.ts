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

  it('has prices that were reviewed in the last 90 days: check them if this fails', () => {
    for (const provider of PROVIDER_CATALOG)
      expect([provider.id, isPriceCurrent(provider, new Date())]).toEqual([provider.id, true]);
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
    expect(g.reserved[0]).toBe((bytes + 384) * 125 + 512 * 500);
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
      costNano: 100 * OPENAI.inputNanoPerToken + 50 * OPENAI.outputNanoPerToken,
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
    // Exactly at the limit, with the kind of text that allows the most bytes; then above it.
    const max = worstCaseNano(ROUTE, maxRequestBytes(DEFAULT_CALL_LIMITS.maxInputTokens));
    const system = (bytes: number) =>
      body({ messages: [{ role: 'system', content: 'p'.repeat(bytes) }] });
    let fits = 0;
    for (let step = 8192; step >= 1; step /= 2) {
      const accepted = await post(transport, system(fits + step)).then(
        () => true,
        () => false,
      );
      // The limit of three requests per turn is not the subject here.
      transport.sent = 0;
      if (accepted) fits += step;
    }
    expect(fits).toBeGreaterThan(12_000);
    expect(Math.max(...g.reserved)).toBeLessThanOrEqual(max);
    expect(Math.max(...g.reserved)).toBeGreaterThan(max * 0.99);
  });

  it('counts every byte that a visitor typed, and not only the letters', async () => {
    upstream(() => json({ usage: USAGE }));
    const transport = new MeteredTransport({
      route: ROUTE,
      gate: gate().value,
      credential: () => KEY,
    });
    const typed = (content: string) =>
      post(transport, body({ messages: [{ role: 'user', content }] }));
    await typed('#'.repeat(3500));
    await expect(typed('#'.repeat(3800))).rejects.toThrow('PROMPT_TOO_LARGE');
    await expect(typed('😀'.repeat(1000))).rejects.toThrow('PROMPT_TOO_LARGE');
  });

  it.each([
    ['a cost above the reservation', { cost: 1 }, 'cost_above_bound', [100, 10, 1e9]],
    [
      'more input than allowed',
      { prompt_tokens: 4097, total_tokens: 4107 },
      'tokens_above_limit',
      [4097, 10, 15_100],
    ],
    [
      'more output than allowed',
      { completion_tokens: 513 },
      'tokens_above_limit',
      [100, 513, 15_100],
    ],
    [
      'hidden reasoning above the limit',
      { total_tokens: 700 },
      'tokens_above_limit',
      [100, 600, 15_100],
    ],
  ])('reports %s together with the real numbers', async (_, usage, breach, numbers) => {
    const [inputTokens, outputTokens, costNano] = numbers;
    upstream(() => json({ usage: { ...USAGE, ...usage } }));
    const g = gate();
    await post(new MeteredTransport({ route: ROUTE, gate: g.value, credential: () => KEY }));
    expect(g.log[1]).toEqual({ kind: 'metered', breach, inputTokens, outputTokens, costNano });
  });

  it('adds what the upstream provider charges when the account has a key of its own', async () => {
    const settled = async (usage: object) => {
      upstream(() => json({ usage: { ...USAGE, cost: 0.000001, is_byok: true, ...usage } }));
      const g = gate();
      await post(new MeteredTransport({ route: ROUTE, gate: g.value, credential: () => KEY }));
      return g.log[1];
    };
    expect(await settled({ cost_details: { upstream_inference_cost: 0.00002 } })).toMatchObject({
      kind: 'metered',
      costNano: 21_000,
    });
    for (const details of [
      {},
      { cost_details: null },
      { cost_details: { upstream_inference_cost: null } },
    ])
      expect(await settled(details)).toMatchObject({ kind: 'unknown', reason: 'missing_usage' });
  });

  it.each([
    ['401', 401, { code: 401 }, 'auth', 401],
    [
      '403 for a flagged message',
      403,
      { code: 403, metadata: { reasons: ['x'] } },
      'forbidden',
      403,
    ],
    [
      '403 for a spent limit',
      403,
      { metadata: { limit_source: 'openrouter_key_limit' } },
      'payment',
      402,
    ],
    [
      '402 for an empty account',
      402,
      { metadata: { limit_source: 'openrouter_credits' } },
      'payment',
      402,
    ],
    [
      '402 while others run',
      402,
      { metadata: { limit_source: 'openrouter_in_flight_budget' } },
      'rate_limit',
      429,
    ],
    ['429 for an empty balance', 429, { code: 'insufficient_quota' }, 'payment', 402],
    ['429', 429, { code: 429 }, 'rate_limit', 429],
    ['400', 400, {}, 'rejected', 400],
  ])('tells %s apart, before and inside a stream', async (_, status, error, reason, shown) => {
    upstream(() => json({ error }, status));
    const g = gate();
    const transport = new MeteredTransport({ route: ROUTE, gate: g.value, credential: () => KEY });
    expect((await post(transport)).status).toBe(shown);
    expect(g.log[1]).toMatchObject({ kind: 'unknown', reason });

    upstream(
      () => new Response(`data: ${JSON.stringify({ error: { code: status, ...error } })}\n\n`),
    );
    const streamed = gate();
    const other = new MeteredTransport({
      route: ROUTE,
      gate: streamed.value,
      credential: () => KEY,
    });
    await expect((await post(other, body({ stream: true }))).text()).rejects.toThrow();
    expect(streamed.log[1]).toMatchObject({ kind: 'unknown', reason });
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

  it.each([
    ['null', null],
    ['a list', []],
    ['a model that is a number', { model: 5, usage: USAGE }],
    ['a count that is a text', { usage: { ...USAGE, total_tokens: 'many' } }],
    ['usage that is a text', { usage: 'much' }],
  ])('counts a reply that is %s as an unknown cost', async (_, reply) => {
    upstream(() => json(reply));
    const g = gate();
    const transport = new MeteredTransport({ route: ROUTE, gate: g.value, credential: () => KEY });
    await post(transport).catch(() => undefined);
    expect(g.log).toMatchObject(['reserve', { kind: 'unknown' }]);
    expect(transport.costNano).toBeNull();
  });

  describe('a stream that is cut off', () => {
    const FINAL = [{ choices: [{ finish_reason: 'stop' }] }, { choices: [], usage: USAGE }];
    /** Read some events, then either the connection breaks or the reader stops. */
    async function cutAfter(events: object[], how: 'break' | 'stop') {
      let sent = false;
      upstream(
        () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                if (sent) return how === 'break' ? controller.error(new Error('reset')) : undefined;
                sent = true;
                const text = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
                controller.enqueue(new TextEncoder().encode(text));
              },
            }),
          ),
      );
      const g = gate();
      const transport = new MeteredTransport({
        route: ROUTE,
        gate: g.value,
        credential: () => KEY,
      });
      const reader = (await post(transport, body({ stream: true }))).body!.getReader();
      await reader.read();
      if (how === 'stop') await reader.cancel();
      else await expect(reader.read()).rejects.toThrow();
      return g.log[1];
    }

    it.each(['break', 'stop'] as const)('after the final report keeps its cost (%s)', async (how) =>
      expect(await cutAfter(FINAL, how)).toMatchObject({ kind: 'metered', costNano: 15_100 }),
    );

    it.each(['break', 'stop'] as const)(
      'does not take a count so far as the end (%s)',
      async (how) =>
        expect(await cutAfter([{ choices: [{}], usage: USAGE }], how)).toMatchObject({
          kind: 'unknown',
          reason: how === 'break' ? 'network' : 'cancelled',
        }),
    );

    it('stops the payer if the count so far is already too high', async () => {
      const running = [{ choices: [{}], usage: { ...USAGE, cost: 0.5 } }];
      expect(await cutAfter(running, 'break')).toMatchObject({
        breach: 'cost_above_bound',
        costNano: 500_000_000,
      });
    });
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
