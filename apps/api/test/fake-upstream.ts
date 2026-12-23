import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Local stand-in for every service that the AI modes talk to: OpenRouter (sign-in, key check,
 * chat), OpenAI (key check, chat), an OpenAI-compatible gateway and Cloudflare Turnstile.
 * The API reaches it through AI_TEST_UPSTREAM, which works with NODE_ENV=test only.
 *
 * It records every request, so tests can assert what really left the API.
 */
export interface RecordedCall {
  host: string;
  path: string;
  credential: string;
  body: Record<string, unknown>;
  /** Text of the last user message. */
  text: string;
  streaming: boolean;
  /** The API closed the connection before the reply was complete. */
  cancelled: boolean;
}

export interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  /** Replaces the whole body. */
  raw?: string;
  /** Planner: tools to call. Default: search the knowledge base for the message. */
  tools?: Array<{ name: string; args: unknown }>;
  answer?: string;
  delayMs?: number;
  /** Pause between the pieces of a streamed answer. */
  pieceMs?: number;
  /** Overwrites parts of the usage report; null leaves the report out. */
  usage?: Record<string, unknown> | null;
  model?: string;
  /** Close the connection after this many pieces. */
  breakAfter?: number;
  /** Send an error event after this many pieces. */
  errorAfter?: number;
  redirect?: string;
}

export interface FakeUpstream {
  url: string;
  chats: RecordedCall[];
  /** Requests that cost nothing: sign-in, key check, Turnstile. */
  others: Array<{ host: string; path: string; credential: string; body: string }>;
  /** Decides the reply to a chat request. */
  onChat: (call: RecordedCall) => FakeReply | void;
  /** Keys that the key check refuses. */
  revoked: Set<string>;
  /** Spending limit that the key check reports for a key. */
  keyLimit: (key: string) => number | null;
  /** Holds the key check back, or answers it with an error status. */
  onKeyCheck: (key: string) => Promise<{ status: number } | void> | { status: number } | void;
  /** Overwrites other parts of that answer, for example the period or the rest. */
  keyInfo: Record<string, unknown>;
  reset(): void;
  close(): Promise<void>;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('base64url');

async function read(req: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text;
}

export async function startFakeUpstream(port = 0): Promise<FakeUpstream> {
  const codes = new Map<string, string>();
  const json = (res: ServerResponse, status: number, body: unknown, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  async function chat(call: RecordedCall, res: ServerResponse) {
    const reply = fake.onChat(call) ?? {};
    if (reply.delayMs) await sleep(reply.delayMs);
    if (res.destroyed) return;
    if (reply.redirect) return void res.writeHead(307, { location: reply.redirect }).end();
    if (reply.status && reply.status >= 400)
      return void res
        .writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers })
        .end(reply.raw ?? JSON.stringify({ error: { code: reply.status, message: 'fake' } }));
    if (reply.raw !== undefined)
      return void res
        .writeHead(200, {
          'content-type': call.streaming ? 'text/event-stream' : 'application/json',
        })
        .end(reply.raw);
    const model = reply.model ?? String(call.body['model']);
    const usage =
      reply.usage === null
        ? undefined
        : {
            prompt_tokens: 1000,
            completion_tokens: 40,
            total_tokens: 1040,
            cost: 0.00012,
            ...reply.usage,
          };

    if (!call.streaming) {
      const tools = reply.tools ?? [
        { name: 'searchKnowledgeBase', args: { query: call.text.split('\n')[0] } },
      ];
      return json(res, 200, {
        id: 'fake',
        object: 'chat.completion',
        model,
        choices: [
          {
            index: 0,
            finish_reason: tools.length ? 'tool_calls' : 'stop',
            message: {
              role: 'assistant',
              content: tools.length ? null : (reply.answer ?? 'Which clinic do you mean?'),
              ...(tools.length
                ? {
                    tool_calls: tools.map((t, i) => ({
                      id: `call_${i}`,
                      type: 'function',
                      function: { name: t.name, arguments: JSON.stringify(t.args) },
                    })),
                  }
                : {}),
            },
          },
        ],
        ...(usage ? { usage } : {}),
      });
    }

    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
    const pieces = (reply.answer ?? 'This text comes from the stand-in model [1].').match(
      /\S+\s*/g,
    )!;
    for (const [i, content] of pieces.entries()) {
      if (reply.breakAfter === i) return void res.destroy();
      if (reply.errorAfter === i) {
        send({ error: { code: 500, message: `fake failure for ${call.credential}` } });
        return void res.end();
      }
      if (res.destroyed) return;
      send({ id: 'fake', model, choices: [{ index: 0, delta: { role: 'assistant', content } }] });
      if (reply.pieceMs) await sleep(reply.pieceMs);
    }
    send({ id: 'fake', model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
    if (usage) send({ id: 'fake', model, choices: [], usage });
    res.end('data: [DONE]\n\n');
  }

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://fake');
    const [, host = '', ...rest] = url.pathname.split('/');
    const path = `/${rest.join('/')}`;
    const credential = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const text = await read(req);
    if (path.endsWith('/chat/completions')) {
      const body = JSON.parse(text) as Record<string, unknown>;
      const messages = body['messages'] as Array<{ role: string; content: string }>;
      const call: RecordedCall = {
        host,
        path,
        credential,
        body,
        text: messages.findLast((m) => m.role === 'user')?.content ?? '',
        streaming: body['stream'] === true,
        cancelled: false,
      };
      fake.chats.push(call);
      res.on('close', () => (call.cancelled = !res.writableFinished));
      return chat(call, res);
    }
    fake.others.push({ host, path, credential, body: text });
    if (host === 'fake' && path === '/calls') return json(res, 200, fake.chats);
    if (host === 'challenges.cloudflare.com') {
      // A token of the tests reads "human:<action>:<anything>[@hostname]".
      const { response } = JSON.parse(text) as { response: string };
      const [, action, hostname] = /^human:(\w+):[^@]*(?:@(.+))?$/.exec(response) ?? [];
      return json(res, 200, {
        success: Boolean(action),
        action,
        hostname: hostname ?? '127.0.0.1',
      });
    }
    if (path === '/auth') {
      const code = randomBytes(16).toString('hex');
      codes.set(code, url.searchParams.get('code_challenge')!);
      const back = new URL(url.searchParams.get('callback_url')!);
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state')!);
      return void res.writeHead(302, { location: back.href }).end();
    }
    if (path === '/api/v1/auth/keys') {
      const { code, code_verifier } = JSON.parse(text) as Record<string, string>;
      const challenge = codes.get(code!);
      codes.delete(code!);
      if (!challenge || challenge !== sha256(code_verifier!))
        return json(res, 403, { error: { message: 'Invalid code or code_verifier' } });
      return json(res, 200, {
        key: `sk-fake-${randomBytes(12).toString('hex')}`,
        user_id: 'fake',
      });
    }
    if (path === '/api/v1/key' || path === '/v1/models') {
      const error = await fake.onKeyCheck(credential);
      if (error) return json(res, error.status, { error: { message: 'fake' } });
      return fake.revoked.has(credential)
        ? json(res, 401, { error: { message: `no such key: ${credential}` } })
        : json(res, 200, {
            data:
              path === '/v1/models'
                ? []
                : {
                    limit: fake.keyLimit(credential),
                    limit_remaining: fake.keyLimit(credential),
                    limit_reset: null,
                    is_management_key: false,
                    expires_at: null,
                    ...fake.keyInfo,
                  },
          });
    }
    json(res, 404, {});
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

  const fake: FakeUpstream = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    chats: [],
    others: [],
    onChat: () => undefined,
    revoked: new Set(),
    keyLimit: () => 1,
    onKeyCheck: () => undefined,
    keyInfo: {},
    reset() {
      fake.chats.length = 0;
      fake.others.length = 0;
      fake.onChat = () => undefined;
      fake.revoked.clear();
      fake.keyLimit = () => 1;
      fake.onKeyCheck = () => undefined;
      fake.keyInfo = {};
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  return fake;
}

// `node --import tsx apps/api/test/fake-upstream.ts 4998` runs it on its own.
if (process.argv[1]?.endsWith('fake-upstream.ts')) {
  const { url } = await startFakeUpstream(Number(process.argv[2] ?? 4998));
  console.info(`Stand-in for the AI services: ${url}`);
}
