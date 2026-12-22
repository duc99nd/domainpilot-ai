import type { ModelRoute } from './catalog.js';

/**
 * The only way a sponsored or visitor-paid request leaves the server.
 *
 * It sits below the SDK, as its `fetch`, so nothing above it can add a retry, change the
 * destination or skip the accounting. For every request it checks the target and the body,
 * asks the gate for permission, adds the credential, and reports what the call used.
 */

export interface CallLimits {
  maxInputTokens: number;
  maxOutputTokens: number;
  maxCallsPerTurn: number;
}
export const DEFAULT_CALL_LIMITS: CallLimits = {
  maxInputTokens: 4096,
  maxOutputTokens: 512,
  maxCallsPerTurn: 3,
};

export type UnknownReason =
  | 'cancelled'
  | 'timeout'
  | 'network'
  | 'server'
  | 'rate_limit'
  | 'auth'
  | 'payment'
  | 'rejected'
  | 'missing_usage'
  | 'model_mismatch';

export type CallResult =
  | { kind: 'metered'; inputTokens: number; outputTokens: number; costNano: number }
  /** The request left the server and its cost is not known: the reservation has to stay. */
  | { kind: 'unknown'; reason: UnknownReason; retryAfterMs: number | null };

/** Decides whether a request may leave, and keeps the record of what it cost. */
export interface CallGate {
  /** Called right before the request. Throws `CallRefusedError` to stop it. */
  reserve(call: { reserveNano: number }): Promise<string>;
  /** The request never left the server. */
  release(ticket: string): Promise<void>;
  settle(ticket: string, result: CallResult): Promise<void>;
}

/** A request that was stopped before it left the server. */
export class CallRefusedError extends Error {
  constructor(
    readonly code: string,
    readonly retryAfterMs: number | null = null,
  ) {
    super(code);
    this.name = 'CallRefusedError';
  }
}

/** The provider failed. Holds no text from the provider: it could repeat the credential. */
class ProviderCallError extends Error {
  constructor(
    readonly reason: UnknownReason,
    readonly status?: number,
  ) {
    super(`Provider call failed (${reason})`);
    this.name = reason === 'timeout' ? 'TimeoutError' : 'ProviderCallError';
  }
}

/**
 * Tokens in a request, without a tokenizer (its tables need about 100 MB of memory).
 * Planner requests measure 4.2 bytes per token, so three ASCII characters per token leaves a
 * margin of 40 %; every other character counts as a whole token.
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    if (char.charCodeAt(0) < 128) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 3) + other;
}

/** Tokens a provider may add around the messages and tools (roles, separators). */
const FRAMING_TOKENS = 256;

/** The most a request can cost: no tokenizer produces more tokens than there are bytes. */
export function worstCaseNano(
  route: ModelRoute,
  bytes: number,
  maxOutputTokens = DEFAULT_CALL_LIMITS.maxOutputTokens,
): number {
  return (
    (bytes + FRAMING_TOKENS) * route.inputNanoPerToken + maxOutputTokens * route.outputNanoPerToken
  );
}

/** Upper bound of the bytes that `estimateTokens` lets through (four bytes per character). */
export const maxRequestBytes = (maxInputTokens: number) => maxInputTokens * 4;

/** Fields copied from the SDK's request. Everything else is dropped. */
const ALLOWED_FIELDS = ['messages', 'tools', 'tool_choice', 'stream'] as const;

const MAX_REPLY_BYTES = 1_000_000;

export interface MeteredOptions {
  route: ModelRoute;
  gate: CallGate;
  /** Read at the last moment, so a credential that was just removed is not used. */
  credential: () => string;
  limits?: CallLimits;
  /** Only for tests: sends the request to a local stand-in for the provider. */
  resolve?: (url: string) => string;
}

export class MeteredTransport {
  /** The last request that was stopped here. The SDK hides the original error. */
  refusal: CallRefusedError | null = null;
  /** Requests that left the server. */
  sent = 0;
  /**
   * Signal of the current call, as its caller made it. The SDK passes on a signal of its own,
   * which no longer tells a timeout from a cancellation.
   */
  signal: AbortSignal | undefined;
  /** Sum of the known costs; null after a call whose cost is unknown. */
  costNano: number | null = 0;

  private readonly limits: CallLimits;

  constructor(private readonly options: MeteredOptions) {
    this.limits = options.limits ?? DEFAULT_CALL_LIMITS;
  }

  /** The last request was not sent because it was too long. */
  isTooLarge(): boolean {
    return this.refusal?.code === 'PROMPT_TOO_LARGE';
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const { route, gate } = this.options;
    const signal = init?.signal ?? undefined;
    const reasonFor = () => abortReason(this.signal) ?? abortReason(signal) ?? 'network';
    let ticket: string;
    let request: { body: string; streaming: boolean };
    let credential: string;
    try {
      request = this.prepare(input, init);
      if (this.sent >= this.limits.maxCallsPerTurn) throw new CallRefusedError('AI_BUSY');
      signal?.throwIfAborted();
      ticket = await gate.reserve({
        reserveNano: worstCaseNano(
          route,
          Buffer.byteLength(request.body),
          this.limits.maxOutputTokens,
        ),
      });
    } catch (error) {
      // Whatever went wrong here, nothing was sent. Without a record there is no permission.
      if (!signal?.aborted)
        this.refusal =
          error instanceof CallRefusedError ? error : new CallRefusedError('AI_STORE_UNAVAILABLE');
      throw error;
    }
    try {
      // Cancelled, or disconnected, while the reservation was being written: nothing was sent.
      signal?.throwIfAborted();
      credential = this.options.credential();
    } catch (error) {
      await gate.release(ticket);
      if (error instanceof CallRefusedError) this.refusal = error;
      throw error;
    }

    this.sent += 1;
    const settle = this.settler(ticket);
    let response: Response;
    try {
      response = await globalThis.fetch(this.options.resolve?.(route.chatUrl) ?? route.chatUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: request.streaming ? 'text/event-stream' : 'application/json',
          authorization: `Bearer ${credential}`,
        },
        body: request.body,
        redirect: 'error',
        ...(signal ? { signal } : {}),
      });
    } catch {
      const reason = reasonFor();
      await settle(unknown(reason));
      throw new ProviderCallError(reason);
    }
    if (!response.ok) return this.failed(response, settle);
    return request.streaming
      ? this.stream(response, settle, reasonFor)
      : this.json(response, settle, reasonFor);
  };

  /** Check what the SDK wants to send and rebuild it from known fields. */
  private prepare(input: Parameters<typeof fetch>[0], init: RequestInit | undefined) {
    const { route } = this.options;
    const url = input instanceof Request ? input.url : String(input);
    if (url !== route.chatUrl || init?.method?.toUpperCase() !== 'POST')
      throw new Error('Blocked a request to an unexpected address');
    if (typeof init.body !== 'string') throw new Error('Blocked a request with an unknown body');
    const sdk = JSON.parse(init.body) as Record<string, unknown>;
    if (sdk['model'] !== route.model) throw new Error('Blocked a request for another model');
    const tools = sdk['tools'];
    if (
      tools !== undefined &&
      !(Array.isArray(tools) && tools.every((t: { type?: unknown }) => t.type === 'function'))
    )
      throw new Error('Blocked a request with a tool that runs at the provider');
    const streaming = sdk['stream'] === true;
    const body = JSON.stringify({
      model: route.model,
      ...Object.fromEntries(
        ALLOWED_FIELDS.filter((f) => sdk[f] !== undefined).map((f) => [f, sdk[f]]),
      ),
      ...(streaming ? { stream_options: { include_usage: true } } : {}),
      ...route.body,
      [route.outputLimitField]: this.limits.maxOutputTokens,
    });
    if (estimateTokens(body) + FRAMING_TOKENS > this.limits.maxInputTokens)
      throw new CallRefusedError('PROMPT_TOO_LARGE');
    return { body, streaming };
  }

  /** Reports the outcome once, whatever happens afterwards. */
  private settler(ticket: string) {
    let done = false;
    return async (result: CallResult) => {
      if (done) return;
      done = true;
      this.costNano =
        this.costNano === null || result.kind === 'unknown'
          ? null
          : this.costNano + result.costNano;
      // A failed write leaves the full reservation in place, which is the safe side.
      await this.options.gate.settle(ticket, result).catch(() => undefined);
    };
  }

  /** Report an error status. The body is read only for its machine-readable code. */
  private async failed(response: Response, settle: (r: CallResult) => Promise<void>) {
    const text = await readLimited(response, 20_000).catch(() => '');
    const outOfCredit = /"(code|type)"\s*:\s*"insufficient[_a-z]*"/i.test(text);
    const status = outOfCredit ? 402 : response.status;
    await settle(unknown(reasonOf(status), retryAfter(response)));
    return new Response(JSON.stringify({ error: { message: 'Provider request failed' } }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  private async json(
    response: Response,
    settle: (r: CallResult) => Promise<void>,
    reasonFor: () => UnknownReason,
  ) {
    let reply: Reply;
    let text: string;
    try {
      text = await readLimited(response, MAX_REPLY_BYTES);
      reply = JSON.parse(text) as Reply;
    } catch {
      const reason = reasonFor();
      await settle(unknown(reason));
      throw new ProviderCallError(reason);
    }
    const problem = this.problemWith(reply);
    if (problem) {
      await settle(unknown(problem));
      throw new ProviderCallError(problem);
    }
    await settle(this.meter(reply.usage));
    return new Response(text, { headers: { 'content-type': 'application/json' } });
  }

  /** Pass server-sent events on one by one, after checking each of them. */
  private stream(
    response: Response,
    settle: (r: CallResult) => Promise<void>,
    reasonFor: () => UnknownReason,
  ) {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = '';
    let bytes = 0;
    let usage: ReportedUsage | undefined;
    const inspect = (line: string) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let event: Reply;
      try {
        event = JSON.parse(data) as Reply;
      } catch {
        throw new ProviderCallError('server');
      }
      const problem = this.problemWith(event);
      if (problem) throw new ProviderCallError(problem);
      usage = event.usage ?? usage;
    };
    const outcome = (fallback: UnknownReason): CallResult =>
      usage ? this.meter(usage) : unknown(fallback);
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          const { done, value } = await reader.read();
          bytes += value?.byteLength ?? 0;
          if (bytes > MAX_REPLY_BYTES) throw new ProviderCallError('server');
          buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
          const end = done ? buffer.length : buffer.lastIndexOf('\n') + 1;
          const complete = buffer.slice(0, end);
          buffer = buffer.slice(end);
          complete.split(/\r?\n/).forEach(inspect);
          if (complete) controller.enqueue(encoder.encode(complete));
          else if (!done) controller.enqueue(new Uint8Array());
          if (done) {
            await settle(outcome('missing_usage'));
            controller.close();
          }
        } catch (error) {
          const reason = error instanceof ProviderCallError ? error.reason : reasonFor();
          await settle(unknown(reason));
          await reader.cancel().catch(() => undefined);
          controller.error(new ProviderCallError(reason));
        }
      },
      cancel: async () => {
        await settle(outcome('cancelled'));
        await reader.cancel().catch(() => undefined);
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  }

  private problemWith(reply: Reply): UnknownReason | null {
    if (reply.error) return reasonOf(Number(reply.error.code) || 500);
    // Some events carry no model. One that names another model is a substitution.
    if (reply.model && !isSameModel(this.options.route.model, reply.model)) return 'model_mismatch';
    return null;
  }

  private meter(usage: ReportedUsage | undefined): CallResult {
    const { route } = this.options;
    const input = usage?.prompt_tokens;
    const total = usage?.total_tokens ?? 0;
    if (!isCount(input) || !isCount(usage?.completion_tokens)) return unknown('missing_usage');
    // Reasoning that is only part of the total is billed as output.
    const output = Math.max(usage.completion_tokens, total - input);
    const byTokens = input * route.inputNanoPerToken + output * route.outputNanoPerToken;
    if (!route.reportsCost)
      return { kind: 'metered', inputTokens: input, outputTokens: output, costNano: byTokens };
    const cost = usage.cost;
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0)
      return unknown('missing_usage');
    return {
      kind: 'metered',
      inputTokens: input,
      outputTokens: output,
      costNano: Math.ceil(cost * 1e9 - 1e-3),
    };
  }
}

interface ReportedUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cost?: number;
}
interface Reply {
  model?: string;
  usage?: ReportedUsage;
  error?: { code?: unknown };
}

const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;

/** The model itself or a dated snapshot of it, such as `name-2026-10-07` or `name-20261007`. */
export function isSameModel(expected: string, actual: string): boolean {
  if (!actual.startsWith(expected)) return false;
  return /^(-\d{4}-?\d{2}-?\d{2})?$/.test(actual.slice(expected.length));
}

const unknown = (reason: UnknownReason, retryAfterMs: number | null = null): CallResult => ({
  kind: 'unknown',
  reason,
  retryAfterMs,
});

function abortReason(signal: AbortSignal | undefined): UnknownReason | null {
  if (!signal?.aborted) return null;
  return (signal.reason as { name?: string } | undefined)?.name === 'TimeoutError'
    ? 'timeout'
    : 'cancelled';
}

function reasonOf(status: number): UnknownReason {
  if (status === 401 || status === 403) return 'auth';
  if (status === 402) return 'payment';
  if (status === 429) return 'rate_limit';
  if (status === 408 || status === 504) return 'timeout';
  return status >= 500 ? 'server' : 'rejected';
}

function retryAfter(response: Response): number | null {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) * 1000 : null;
}

async function readLimited(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString('utf8');
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error('Reply too large');
    }
    chunks.push(value);
  }
}
