import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPrismaClient, maintainDemo, type Database } from '@careguide/database';
import type { AiStatus, AiTurnMeta, ChatAction, ChatAi, DomainId, Locale } from '@careguide/shared';

const MAIN = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const PORT = process.env['INTEGRATION_API_PORT'] ?? '4180';
const BASE = `http://127.0.0.1:${PORT}/api`;
/** What the API believes to be the address of the web app. */
export const WEB_ORIGIN = 'http://127.0.0.1:3190';

export interface StreamPart {
  type: string;
  data?: unknown;
  delta?: string;
  errorText?: string;
  messageMetadata?: {
    toolCalls: string[];
    execution: Record<string, unknown>;
    intent: string;
    provider: string;
    model: string;
    mock: boolean;
    inputTokens: number | null;
    ai: AiTurnMeta;
  };
}

export interface Reply {
  parts: StreamPart[];
  text: string;
  error: string | null;
  tools: string[];
  meta: StreamPart['messageMetadata'];
  status: number;
  retryAfter: number | null;
  /** Data of the first card of a type. */
  card<T = Record<string, unknown>>(type: string): T | undefined;
}

/** One browser: keeps its own session cookie and talks to the API over HTTP only. */
export class Browser {
  cookie = '';
  private csrf = '';

  constructor(private readonly options: { base?: string; headers?: Record<string, string> } = {}) {}

  async request(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      signal?: AbortSignal;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Response> {
    const response = await fetch(`${this.options.base ?? BASE}${path}`, {
      method: init.method ?? (init.body ? 'POST' : 'GET'),
      redirect: 'manual',
      ...(init.signal ? { signal: init.signal } : {}),
      headers: {
        ...this.options.headers,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...init.headers,
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    const set = response.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    return response;
  }

  async json<T = unknown>(path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const response = await this.request(path, body ? { body } : {});
    return { status: response.status, body: (await response.json()) as T };
  }

  /** The AI modes as this session sees them. Also fetches the token that writes need. */
  async ai(): Promise<AiStatus> {
    const { body } = await this.json<AiStatus>('/ai/status');
    this.csrf = body.csrfToken;
    return body;
  }

  async aiPost<T = AiStatus & { code?: string; url?: string }>(path: string, body: unknown = {}) {
    if (!this.csrf) await this.ai();
    const response = await this.request(`/ai/${path}`, {
      body,
      headers: { 'x-csrf-token': this.csrf },
    });
    return { status: response.status, body: (await response.json()) as T };
  }

  async chat(
    conversationId: string,
    message: {
      text?: string;
      action?: ChatAction;
      domain?: DomainId;
      locale?: Locale;
      ai?: ChatAi;
    },
    signal?: AbortSignal,
  ): Promise<Reply> {
    const response = await this.request('/chat', {
      body: { conversationId, locale: 'en', ...message },
      ...(signal ? { signal } : {}),
    });
    const body = await response.text();
    const parts = body
      .split('\n')
      .filter((line) => line.startsWith('data: {'))
      .map((line) => JSON.parse(line.slice(6)) as StreamPart);
    const error =
      parts.find((p) => p.type === 'error')?.errorText ?? (response.ok ? null : `HTTP ${body}`);
    const meta = parts.find((p) => p.type === 'message-metadata')?.messageMetadata;
    const retryAfter = response.headers.get('retry-after');
    return {
      meta,
      status: response.status,
      retryAfter: retryAfter === null ? null : Number(retryAfter),
      parts,
      error,
      text: parts.map((p) => p.delta ?? '').join(''),
      tools: meta?.toolCalls ?? [],
      card: <T>(type: string) => parts.find((p) => p.type === `data-${type}`)?.data as T,
    };
  }
}

export const newConversation = () => randomUUID();

/** Starts the built API on the test database, in mock mode and without any key. */
export interface RunningApi {
  base: string;
  /** Everything the process has logged. */
  output(): string;
  stop(): Promise<void>;
}

/** Empties the counters. Without the mark of the daily upkeep a server would start it now. */
export const forgetLimits = (db: Database) =>
  db.$executeRaw`DELETE FROM rate_windows WHERE bucket <> 'maintenance'`;

export async function startApi(
  env: Record<string, string> = {},
  port = Number(PORT),
): Promise<RunningApi> {
  const base = `http://127.0.0.1:${port}/api`;
  const database = process.env['TEST_DATABASE_URL'];
  if (!database?.includes('_test')) throw new Error('Integration tests need TEST_DATABASE_URL');
  // Otherwise the API does it after the start, and its locks meet a TRUNCATE of the tests.
  const db = createPrismaClient(database);
  await maintainDemo(db).finally(() => db.$disconnect());
  let output = '';
  const child: ChildProcess = spawn(process.execPath, [MAIN], {
    env: {
      PATH: process.env['PATH'],
      HOME: process.env['HOME'],
      NODE_ENV: 'test',
      DATABASE_URL: database,
      API_PORT: String(port),
      WEB_ORIGIN,
      SESSION_SECRET: 'integration-tests-only-secret',
      LLM_PROVIDER: 'mock',
      LLM_MODEL: '',
      LLM_API_KEY: '',
      LLM_BASE_URL: '',
      LLM_API_PROTOCOL: '',
      LLM_REASONING_EFFORT: '',
      OPENAI_API_KEY: '',
      GOOGLE_API_KEY: '',
      EMBEDDING_PROVIDER: 'none',
      RETRIEVAL_MODE: 'lexical',
      CHAT_RATE_LIMIT_PER_MINUTE: '1000',
      ...env,
    },
    stdio: 'pipe',
  });
  child.stdout?.on('data', (chunk) => (output += chunk));
  child.stderr?.on('data', (chunk) => (output += chunk));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  for (let i = 0; i < 300; i++) {
    // A server that failed to start must not be replaced by another one on this port.
    if (child.exitCode !== null) throw new Error(`The API did not start:\n${output}`);
    if (output.includes('API listening') && (await fetch(`${base}/health`).catch(() => null))?.ok)
      return {
        base,
        output: () => output,
        async stop() {
          child.kill('SIGTERM');
          await exited;
        },
      };
    await sleep(100);
  }
  child.kill('SIGKILL');
  throw new Error(`The API did not become ready:\n${output}`);
}
