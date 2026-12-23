import { z } from 'zod';
import { nanoFromUsd, type ModelRoute } from './catalog.js';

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
  /** The provider refused the credential itself. */
  | 'auth'
  /** An empty balance or a spent limit. */
  | 'payment'
  /** Refused for another reason, such as a moderation rule. The credential may be fine. */
  | 'forbidden'
  | 'rejected'
  | 'missing_usage'
  | 'model_mismatch';

/** The provider used more than the server had assumed as the upper bound. */
export type Breach = 'cost_above_bound' | 'tokens_above_limit';

export type CallResult =
  | {
      kind: 'metered';
      inputTokens: number;
      outputTokens: number;
      costNano: number;
      breach?: Breach;
    }
  /** The request left the server and its cost is not known: the reservation has to stay. */
  | { kind: 'unknown'; reason: UnknownReason; retryAfterMs: number | null };

/** Decides whether a request may leave, and keeps the record of what it cost. */
export interface CallGate {
  /** Called right before the request. Throws `CallRefusedError` to stop it. */
  reserve(call: { reserveNano: number }): Promise<string>;
  /**
   * The request never left the server. Neither this nor `settle` may fail: what cannot be
   * written now has to be kept, and to be written before the next reservation.
   */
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
 * Upper bound for the tokens of a request. A tokenizer would need about 130 MB of memory per
 * vocabulary, and those of the current models are not public, so the text is counted by what
 * is known about it:
 *
 * - Prompts and tool schemas are written in this repository. They measure 4.2 bytes per token.
 * - Tool results, passages and earlier replies are ordinary text, down to 2.3 bytes per token
 *   in Vietnamese.
 * - A visitor can type anything. Only one token per byte is certain for that.
 *
 * `tokens.test.ts` compares the first two with two public tokenizers. Should a provider still
 * report more than the limit, the payments stop (`tokens_above_limit`).
 */
const FIXED_BYTES_PER_TOKEN = 3.5;
const TEXT_BYTES_PER_TOKEN = 2;

/** Tokens a provider may add around the messages and tools (roles, separators, instructions). */
const FRAMING_TOKENS = 384;

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? '');

/**
 * @param visitorText What the visitor typed, when it is only a part of the last message. Null:
 *   everything in the user messages comes from the visitor.
 */
export function tokenBound(body: string, visitorText: string | null): number {
  const { messages } = JSON.parse(body) as { messages: Array<{ role: string; content: unknown }> };
  const dynamic = messages.filter((m) => m.role !== 'system');
  const dynamicBytes = dynamic.reduce((sum, m) => sum + jsonBytes(m), 0);
  const visitorBytes =
    visitorText === null
      ? dynamic.reduce((sum, m) => sum + (m.role === 'user' ? jsonBytes(m.content) : 0), 0)
      : Math.min(jsonBytes(visitorText), dynamicBytes);
  return (
    Math.ceil((Buffer.byteLength(body) - dynamicBytes) / FIXED_BYTES_PER_TOKEN) +
    Math.ceil((dynamicBytes - visitorBytes) / TEXT_BYTES_PER_TOKEN) +
    visitorBytes +
    FRAMING_TOKENS
  );
}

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

/** Upper bound of the bytes that `tokenBound` lets through. */
export const maxRequestBytes = (maxInputTokens: number) =>
  Math.floor((maxInputTokens - FRAMING_TOKENS) * FIXED_BYTES_PER_TOKEN);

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
  /** See `tokenBound`. */
  visitorText: string | null = null;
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
    let reserveNano: number;
    let credential: string;
    try {
      request = this.prepare(input, init);
      if (this.sent >= this.limits.maxCallsPerTurn) throw new CallRefusedError('AI_BUSY');
      signal?.throwIfAborted();
      reserveNano = worstCaseNano(
        route,
        Buffer.byteLength(request.body),
        this.limits.maxOutputTokens,
      );
      ticket = await gate.reserve({ reserveNano });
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
      // The last step before the request: the permission may have ended a moment ago.
      credential = this.options.credential();
    } catch (error) {
      if (error instanceof CallRefusedError) this.refusal = error;
      await gate.release(ticket);
      throw error;
    }

    this.sent += 1;
    const settle = this.settler(ticket, reserveNano);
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
      ? this.stream(response, settle, reasonFor, reserveNano)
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
    if (tokenBound(body, this.visitorText) > this.limits.maxInputTokens)
      throw new CallRefusedError('PROMPT_TOO_LARGE');
    return { body, streaming };
  }

  /** Reports the outcome once, whatever happens afterwards. */
  private settler(ticket: string, reserveNano: number) {
    let done = false;
    return async (outcome: CallResult) => {
      if (done) return;
      done = true;
      const breach = outcome.kind === 'metered' ? this.breachOf(outcome, reserveNano) : null;
      const result = breach ? { ...outcome, breach } : outcome;
      this.costNano =
        this.costNano === null || result.kind === 'unknown'
          ? null
          : this.costNano + result.costNano;
      await this.options.gate.settle(ticket, result);
    };
  }

  private breachOf(
    { inputTokens, outputTokens, costNano }: Extract<CallResult, { kind: 'metered' }>,
    reserveNano: number,
  ): Breach | null {
    if (costNano > reserveNano) return 'cost_above_bound';
    const { maxInputTokens, maxOutputTokens } = this.limits;
    return inputTokens > maxInputTokens || outputTokens > maxOutputTokens
      ? 'tokens_above_limit'
      : null;
  }

  /** Report an error status. The body is read only for its machine-readable codes. */
  private async failed(response: Response, settle: (r: CallResult) => Promise<void>) {
    const text = await readLimited(response, 20_000).catch(() => '');
    const reason = reasonOf(response.status, errorIn(text));
    await settle(unknown(reason, retryAfter(response)));
    const status = { payment: 402, rate_limit: 429 }[reason as string] ?? response.status;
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
      reply = ReplySchema.parse(JSON.parse(text));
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
    reserveNano: number,
  ) {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = '';
    let bytes = 0;
    let usage: Reply['usage'];
    /** The model has finished. A report before that may be only the count so far. */
    let finished = false;
    const inspect = (line: string) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (data === '[DONE]') finished = true;
      if (!data || data === '[DONE]') return;
      let event: Reply;
      try {
        event = ReplySchema.parse(JSON.parse(data));
      } catch {
        throw new ProviderCallError('server');
      }
      const problem = this.problemWith(event);
      if (problem) throw new ProviderCallError(problem);
      usage = event.usage ?? usage;
      finished ||= Boolean(event.choices?.some((c) => c.finish_reason));
    };
    /** The report if it is final, or already shows too much. Otherwise the cost is not known. */
    const outcome = (fallback: UnknownReason): CallResult => {
      const metered = usage ? this.meter(usage) : unknown(fallback);
      if (metered.kind === 'unknown' || finished) return metered;
      return this.breachOf(metered, reserveNano) ? metered : unknown(fallback);
    };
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
            finished = true;
            await settle(outcome('missing_usage'));
            controller.close();
          }
        } catch (error) {
          const reported = error instanceof ProviderCallError;
          const reason = reported ? error.reason : reasonFor();
          // A connection that breaks after the report does not make the cost unknown.
          await settle(reported ? unknown(reason) : outcome(reason));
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
    if (reply.error) {
      const error = reportedError(reply.error);
      return reasonOf(Number(error.code) || 500, error);
    }
    // Some events carry no model. One that names another model is a substitution.
    if (reply.model && !isSameModel(this.options.route.model, reply.model)) return 'model_mismatch';
    return null;
  }

  private meter(usage: Reply['usage']): CallResult {
    const { route } = this.options;
    const input = usage?.prompt_tokens;
    const reported = usage?.completion_tokens;
    const total = usage?.total_tokens ?? 0;
    if (!usage || !isCount(input) || !isCount(reported) || !isCount(total))
      return unknown('missing_usage');
    // Reasoning that is only part of the total is billed as output.
    const output = Math.max(reported, total - input);
    const byTokens = input * route.inputNanoPerToken + output * route.outputNanoPerToken;
    if (!route.reportsCost)
      return { kind: 'metered', inputTokens: input, outputTokens: output, costNano: byTokens };
    // With a key of the upstream provider in the account, `cost` is only the fee of OpenRouter.
    const parts = usage.is_byok
      ? [usage.cost, usage.cost_details?.upstream_inference_cost]
      : [usage.cost];
    if (!parts.every(isAmount)) return unknown('missing_usage');
    return {
      kind: 'metered',
      inputTokens: input,
      outputTokens: output,
      costNano: parts.reduce((sum, usd) => sum + nanoFromUsd(usd), 0),
    };
  }
}

const anything = z.unknown().optional();
/** The parts of a reply that matter for the payment. Numbers are checked where they are used. */
const ReplySchema = z.object({
  model: z.string().nullish(),
  usage: z
    .object({
      prompt_tokens: anything,
      completion_tokens: anything,
      total_tokens: anything,
      cost: anything,
      is_byok: anything,
      cost_details: z.object({ upstream_inference_cost: anything }).nullish().catch(null),
    })
    .nullish(),
  error: anything,
  choices: z
    .array(z.object({ finish_reason: anything }))
    .nullish()
    .catch(null),
});
type Reply = z.infer<typeof ReplySchema>;
const ErrorSchema = z.object({
  code: anything,
  type: anything,
  metadata: z.object({ limit_source: anything }).nullish().catch(null),
});
type ReportedError = Partial<z.infer<typeof ErrorSchema>>;
const reportedError = (value: unknown): ReportedError => ErrorSchema.safeParse(value).data ?? {};

const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
const isAmount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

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

function errorIn(text: string): ReportedError {
  try {
    return reportedError(ReplySchema.parse(JSON.parse(text)).error);
  } catch {
    return {};
  }
}

/**
 * Only 401 says that the credential is not valid. OpenRouter also answers 403 for a flagged
 * message and for a spent limit, and names the limit in `limit_source`.
 */
function reasonOf(status: number, error: ReportedError): UnknownReason {
  const limit = String(error.metadata?.limit_source ?? '');
  if (limit === 'openrouter_in_flight_budget') return 'rate_limit';
  if (/(_key_limit|_credits|_budget)$/.test(limit)) return 'payment';
  if ([error.code, error.type].some((c) => /^insufficient[_a-z]*$/i.test(String(c))))
    return 'payment';
  if (status === 401) return 'auth';
  if (status === 402) return 'payment';
  if (status === 403) return 'forbidden';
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
