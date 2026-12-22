import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { modelTools } from '../agent/tool-runtime.js';
import { createHealthcareDomain } from '../domains/healthcare/index.js';

const { tools: TOOLS } = createHealthcareDomain({} as Parameters<typeof createHealthcareDomain>[0]);
import { classifyProviderError } from './errors.js';
import { parseGatewayUrl, type GatewayProtocol } from './gateway.js';
import { EmptyReplyError, createLlmProvider } from './provider.js';

/** The real LangChain OpenAI adapter against a fake HTTP layer: no network, no key. */
interface SentRequest {
  url: string;
  headers: Headers;
  redirect?: string;
  body: Record<string, unknown>;
}
const requests: SentRequest[] = [];

function respondWith(make: (streaming: boolean) => Response | Promise<Response>) {
  requests.length = 0;
  vi.stubGlobal('fetch', async (url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const headers = new Headers(init.headers);
    requests.push({ url: String(url), headers, redirect: init.redirect, body });
    return make(body['stream'] === true);
  });
}

const MODEL = 'gpt-5.6-luna';
const gateway = (protocol: GatewayProtocol, baseUrl = 'https://gw.example/v1') =>
  createLlmProvider({
    provider: 'openai-compatible',
    model: MODEL,
    timeoutMs: 1000,
    maxRetries: 0,
    maxOutputTokens: 512,
    gateway: { baseUrl, apiKey: 'not-a-real-key', protocol, reasoningEffort: 'none' },
  });
const PLAN = { system: 'S', history: [], user: 'Find a dermatologist', tools: modelTools(TOOLS) };
const ANSWER = { system: 'S', prompt: 'P' };

async function readAll(stream: AsyncGenerator<string, unknown>) {
  let text = '';
  let next = await stream.next();
  while (!next.done) {
    text += next.value;
    next = await stream.next();
  }
  return { text, usage: next.value };
}
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );
const sse = (events: Array<string | { type?: string }>) =>
  new Response(
    events
      .map((e) =>
        typeof e === 'string'
          ? `data: ${e}\n\n`
          : `${e.type ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`,
      )
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );

// --- Replies in both wire formats, with the same meaning.
const ARGS = '{"specialty":"dermatology"}';
const response = (fields: object) => ({
  id: 'resp_1',
  object: 'response',
  created_at: 1,
  model: MODEL,
  status: 'completed',
  error: null,
  incomplete_details: null,
  output: [],
  usage: {
    input_tokens: 100,
    output_tokens: 20,
    total_tokens: 120,
    input_tokens_details: { cached_tokens: 64, cache_write_tokens: 7 },
    output_tokens_details: { reasoning_tokens: 5 },
    cost: 0.0125,
  },
  ...fields,
});
const message = { type: 'message', id: 'm', role: 'assistant', status: 'completed' };
const delta = (text: string) => ({
  type: 'response.output_text.delta',
  item_id: 'm',
  output_index: 0,
  content_index: 0,
  delta: text,
});
const completion = {
  id: 'c1',
  object: 'chat.completion',
  created: 1,
  model: MODEL,
  usage: {
    prompt_tokens: 100,
    completion_tokens: 20,
    total_tokens: 120,
    prompt_tokens_details: { cached_tokens: 64, cache_write_tokens: 7 },
    completion_tokens_details: { reasoning_tokens: 5 },
    cost: 0.0125,
  },
};
const chunk = (fields: object, finish: string | null = null) => ({
  ...completion,
  usage: null,
  object: 'chat.completion.chunk',
  choices: [{ index: 0, delta: fields, finish_reason: finish }],
});

const REPLIES = {
  responses: {
    path: 'https://gw.example/v1/responses',
    plan: () =>
      Response.json(
        response({
          output: [
            {
              type: 'function_call',
              id: 'f',
              call_id: 'c',
              name: 'searchProviders',
              arguments: ARGS,
            },
          ],
        }),
      ),
    answer: () =>
      sse([
        { type: 'response.created', response: response({ status: 'in_progress', usage: null }) },
        { type: 'response.output_item.added', output_index: 0, item: { ...message, content: [] } },
        delta('Hel'),
        delta('lo'),
        { type: 'response.completed', response: response({}) },
      ] as Array<{ type: string }>),
    empty: () => Response.json(response({ status: 'incomplete' })),
    finish: { plan: 'completed', answer: 'completed' },
    // LangChain passes on its own summary for this kind of reply, without the cost.
    plannedUsage: { raw: { 'input_token_details.cache_creation': 7, total_tokens: 120 } },
    limit: 'max_output_tokens',
    cacheWrites: 'input_tokens_details.cache_write_tokens',
  },
  'chat-completions': {
    path: 'https://gw.example/v1/chat/completions',
    plan: () =>
      Response.json({
        ...completion,
        choices: [
          {
            index: 0,
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'c',
                  type: 'function',
                  function: { name: 'searchProviders', arguments: ARGS },
                },
              ],
            },
          },
        ],
      }),
    answer: () =>
      sse([
        chunk({ role: 'assistant', content: 'Hel' }),
        chunk({ content: 'lo' }),
        chunk({}, 'stop'),
        { ...completion, object: 'chat.completion.chunk', choices: [] } as object,
        '[DONE]',
      ]),
    empty: () =>
      Response.json({
        ...completion,
        choices: [
          { index: 0, finish_reason: 'length', message: { role: 'assistant', content: '' } },
        ],
      }),
    finish: { plan: 'tool_calls', answer: 'stop' },
    plannedUsage: {
      reportedCost: 0.0125,
      raw: { 'prompt_tokens_details.cache_write_tokens': 7, total_tokens: 120 },
    },
    limit: 'max_completion_tokens',
    cacheWrites: 'prompt_tokens_details.cache_write_tokens',
  },
} as const;

// Loaded on first use. On a busy machine that alone can take longer than one test may.
beforeAll(() => import('@langchain/openai'), 30_000);

beforeEach(() => {
  // What a developer machine may have set for other tools.
  vi.stubEnv('OPENAI_API_KEY', 'other-key');
  vi.stubEnv('OPENAI_BASE_URL', 'https://other.example/v1');
  vi.stubEnv('OPENAI_ORG_ID', 'org-private');
  vi.stubEnv('OPENAI_ORGANIZATION', 'org-private');
  vi.stubEnv('OPENAI_PROJECT_ID', 'project-private');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each(['responses', 'chat-completions'] as const)('gateway with %s', (protocol) => {
  const reply = REPLIES[protocol];

  it('returns structured tool calls, token details and the model that answered', async () => {
    respondWith(reply.plan);
    const result = await (await gateway(protocol)).plan(PLAN);
    expect(result.calls).toMatchObject([
      { name: 'searchProviders', args: { specialty: 'dermatology' } },
    ]);
    expect(result.usage).toMatchObject({
      inputTokens: 100,
      cachedInputTokens: 64,
      outputTokens: 20,
      reasoningTokens: 5,
      finishReason: reply.finish.plan,
      model: MODEL,
      ...reply.plannedUsage,
    });
  });

  it('does not turn a missing usage report into zero tokens', async () => {
    const without = async (original: Response) => {
      const text = await original.text();
      const usage = /"usage":\{(?:[^{}]|\{[^{}]*\})*\}/g;
      return new Response(text.replace(usage, '"usage":null'), { headers: original.headers });
    };
    respondWith((streaming) => without(streaming ? reply.answer() : reply.plan()));
    const provider = await gateway(protocol);
    const missing = { inputTokens: null, outputTokens: null };
    expect((await provider.plan(PLAN)).usage).toMatchObject(missing);
    expect((await readAll(provider.stream(ANSWER))).usage).toMatchObject(missing);
  });

  it('streams text and reports usage once', async () => {
    respondWith(reply.answer);
    const { text, usage } = await readAll((await gateway(protocol)).stream(ANSWER));
    expect(text).toBe('Hello');
    expect(usage).toMatchObject({
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 64,
      reasoningTokens: 5,
      finishReason: reply.finish.answer,
      model: MODEL,
      reportedCost: 0.0125,
      raw: { [reply.cacheWrites]: 7 },
    });
  });

  it('sends the key to the gateway only, without identifiers of other accounts', async () => {
    respondWith(reply.plan);
    await (await gateway(protocol)).plan(PLAN);
    const [request] = requests;
    expect(request!.url).toBe(reply.path);
    expect(request!.redirect).toBe('error');
    expect(request!.headers.get('authorization')).toBe('Bearer not-a-real-key');
    const sent = JSON.stringify([...request!.headers, request!.body]);
    expect(sent).not.toMatch(/other-key|org-private|project-private/);
  });

  it('sends limits, optional tool arguments and no sampling settings', async () => {
    respondWith(reply.plan);
    await (await gateway(protocol)).plan(PLAN);
    const { body } = requests[0]!;
    expect(body).toMatchObject({ model: MODEL, [reply.limit]: 512 });
    expect(body).not.toHaveProperty('temperature');
    expect(JSON.stringify(body)).toContain(
      '"effort":"none"'.replace(
        '"effort"',
        protocol === 'responses' ? '"effort"' : '"reasoning_effort"',
      ),
    );
    const tools = JSON.stringify(body['tools']);
    expect(tools).toContain('"strict":false');
    expect(tools).not.toContain('"strict":true');
    if (protocol === 'responses') expect(body['store']).toBe(false);
  });

  it('treats a reply without text or tool calls as a failure and keeps its usage', async () => {
    respondWith(reply.empty);
    const error = await failure((await gateway(protocol)).plan(PLAN));
    expect(error).toBeInstanceOf(EmptyReplyError);
    expect((error as EmptyReplyError).usage.outputTokens).toBe(20);
  });

  it.each([
    [401, 'invalid_api_key', 'auth'],
    [402, 'payment_required', 'insufficient_credit'],
    [403, 'insufficient_user_quota', 'insufficient_credit'],
    [429, 'insufficient_quota', 'insufficient_credit'],
    [429, 'rate_limit_exceeded', 'rate_limit'],
    [404, 'model_not_found', 'invalid_request'],
    [400, 'unsupported_parameter', 'invalid_request'],
    [500, 'server_error', 'server'],
  ])('classifies HTTP %i %s as %s after a single request', async (status, code, kind) => {
    respondWith(() => Response.json({ error: { code, message: 'refused' } }, { status }));
    const provider = await gateway(protocol);
    expect(classifyProviderError(await failure(provider.plan(PLAN))).kind).toBe(kind);
    expect(requests).toHaveLength(1);
    expect(classifyProviderError(await failure(readAll(provider.stream(ANSWER)))).kind).toBe(kind);
    expect(requests).toHaveLength(2);
  });

  it('does not repeat a request that times out', async () => {
    respondWith(() => Promise.reject(new DOMException('timed out', 'TimeoutError')));
    const error = await failure((await gateway(protocol)).plan(PLAN));
    expect(classifyProviderError(error).kind).toBe('timeout');
    expect(requests).toHaveLength(1);
  });
});

describe('errors inside a successful stream', () => {
  it.each([
    [
      { type: 'error', code: 'insufficient_quota', message: 'x', param: null },
      'insufficient_credit',
    ],
    [{ type: 'response.failed', response: response({ status: 'failed' }) }, 'empty_reply'],
  ])('are failures: %o', async (event, kind) => {
    respondWith(() => sse([event]));
    const error = await failure(readAll((await gateway('responses')).stream(ANSWER)));
    expect(classifyProviderError(error).kind).toBe(kind);
  });
});

describe('gateway configuration', () => {
  it.each([
    ['https://gw.example/v1', 'gw.example'],
    ['https://gw.example:8443/v1/', 'gw.example:8443'],
    ['http://localhost:11434/v1', 'localhost:11434'],
  ])('accepts %s', (url, host) => expect(parseGatewayUrl(url).host).toBe(host));

  it.each([
    [undefined, 'requires LLM_BASE_URL'],
    ['', 'requires LLM_BASE_URL'],
    ['gw.example/v1', 'valid URL'],
    ['http://gw.example/v1', 'https'],
    ['http://localhost.evil.example/v1', 'https'],
    ['ftp://gw.example/v1', 'https'],
    ['https://user:hunter2@gw.example/v1', 'credentials'],
    ['https://gw.example/v1?key=hunter2', 'query'],
  ])('rejects %s without repeating it', (url, message) => {
    expect(() => parseGatewayUrl(url)).toThrow(message);
    expect(() => parseGatewayUrl(url)).not.toThrow('hunter2');
  });

  it('needs a key and a model, and never borrows another key', async () => {
    const config = {
      provider: 'openai-compatible',
      timeoutMs: 1000,
      maxRetries: 0,
      maxOutputTokens: 512,
      openaiApiKey: 'other-key',
    } as const;
    const baseUrl = 'https://gw.example/v1';
    await expect(
      createLlmProvider({ ...config, model: MODEL, gateway: { baseUrl } }),
    ).rejects.toThrow('LLM_API_KEY');
    await expect(
      createLlmProvider({ ...config, gateway: { baseUrl, apiKey: 'k' } }),
    ).rejects.toThrow('LLM_MODEL');
  });
});
