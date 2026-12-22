import {
  EmptyReplyError,
  ProviderUnavailableError,
  classifyProviderError,
  type LlmProvider,
  type ProviderFailure,
  type Usage,
} from '@careguide/ai';
import type { ProviderErrorKind } from '@careguide/shared';
import { randomUUID } from 'node:crypto';
import type { RequestLedger } from './ledger.js';

export interface QuotaOptions {
  /** Upper bound on requests per minute; requests are spaced evenly, never sent in bursts. */
  requestsPerMinute: number;
  /** Hard cap on requests for this process, retries included. */
  maxRequests: number;
  /** Limit for one request, not counting time spent waiting for the rate limit. */
  requestTimeoutMs: number;
  /** Extra attempts after a rate limit, a server error or a network failure. */
  maxRetries: number;
  /**
   * For providers that charge: every rejected request ends the run, and so does a
   * reply that shows that the bill is not what was agreed. Off for the free tier,
   * where a rejected request costs nothing and belongs to its case.
   */
  strictBilling?: boolean;
  /** Output limit sent with each request; a longer reply means that it was ignored. */
  maxOutputTokens?: number;
  /** Written to before and after every request. */
  ledger?: RequestLedger;
  /** Values that must never be printed, such as the API key. */
  secrets?: readonly string[];
}

/** One HTTP request to the provider. */
export interface ApiRequest {
  purpose: 'plan' | 'answer';
  outcome: 'ok' | ProviderErrorKind;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Anything but STOP means the reply was cut off, blocked or malformed. */
  finishReason: string | null;
  /** Time to the first text of a streamed answer. */
  ttftMs: number | null;
  /** Names of the tools the model asked for. */
  toolCalls: string[];
  requestedModel: string;
  returnedModel: string | null;
  cachedInputTokens: number | null;
  reasoningTokens: number | null;
  reportedCost: number | null;
  /** All numbers of the provider's own usage report, to compare with its bill. */
  rawUsage: Record<string, number> | null;
}

/** What is known about a request when it ends. */
interface Outcome {
  usage?: Usage;
  ttftMs?: number;
  toolCalls?: string[];
}

/** Why no further request may be sent in this run. */
export type StopReason =
  | 'daily_quota'
  | 'rate_limit'
  | 'request_budget'
  | 'auth'
  | 'insufficient_credit'
  | 'invalid_request'
  /** Paid providers only: the first request failed, so nothing is known to work. */
  | 'provider_unavailable'
  /** Paid providers only: another model, no token counts, or more output than allowed. */
  | 'unexpected_billing'
  /** Paid providers only: the model never asked for a tool. */
  | 'no_tool_calls';

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const systemClock: Clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** A requested delay longer than this means "come back later", not "retry". */
const MAX_RETRY_WAIT_MS = 120_000;
const RETRYABLE = new Set<ProviderErrorKind>(['rate_limit', 'server', 'network']);

/** Provider message for the console, without long tokens that could be a key (quota names have no digits). */
function describe(error: unknown, status: number | null, secrets: readonly string[]): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const message = cause instanceof Error ? cause.message : String(cause);
  const safe = secrets.filter(Boolean).reduce((m, s) => m.replaceAll(s, '[redacted]'), message);
  return `HTTP ${status ?? '?'}: ${safe}`
    .replace(/(?=[\w-]*\d)[\w-]{30,}/g, '[redacted]')
    .slice(0, 600);
}

export class RunStoppedError extends Error {
  constructor(readonly reason: StopReason) {
    super(`No more requests in this run: ${reason}`);
    this.name = 'RunStoppedError';
  }
}

/**
 * Wraps a live provider so that an evaluation stays inside a free quota. It
 * sits at the level of single API requests, so planning, repair and answer
 * generation all count. The wrapped provider must not retry on its own.
 *
 * Once `stopped` is set nothing more is sent; the case that was running did not
 * get a fair chance and must be repeated by a resumed run.
 */
export class QuotaGuard implements LlmProvider {
  readonly name;
  readonly model;
  readonly isMock;
  stopped: StopReason | null = null;
  /** What the provider said when it caused the stop. */
  stopDetail: string | null = null;
  totalRequests = 0;
  /** Case that the next requests belong to. */
  caseId: string | null = null;
  /** Identifies this invocation in the ledger. */
  readonly runId = randomUUID();
  /** Called whenever a request has been counted, before it is sent. */
  onRequest: (() => void) | null = null;

  private requests: ApiRequest[] = [];
  private waitedMs = 0;
  private nextStart = 0;
  private setupVerified = false;

  constructor(
    private readonly inner: LlmProvider,
    private readonly options: QuotaOptions,
    private readonly clock: Clock = systemClock,
  ) {
    if (!(options.requestsPerMinute > 0)) throw new Error('requestsPerMinute must be positive');
    if (!(options.maxRequests > 0)) throw new Error('maxRequests must be positive');
    this.name = inner.name;
    this.model = inner.model;
    this.isMock = inner.isMock;
  }

  /** Tell the guard that an earlier session already got valid replies with this setup. */
  markSetupVerified(): void {
    this.setupVerified = true;
  }

  get remainingRequests(): number {
    return this.options.maxRequests - this.totalRequests;
  }

  /** Requests sent and time spent waiting since the last call. */
  take(): { requests: ApiRequest[]; waitedMs: number } {
    const taken = { requests: this.requests, waitedMs: this.waitedMs };
    this.requests = [];
    this.waitedMs = 0;
    return taken;
  }

  async plan(input: Parameters<LlmProvider['plan']>[0]) {
    for (let attempt = 0; ; attempt += 1) {
      const request = await this.begin('plan');
      const { signal, timeout } = this.limit(input.signal);
      try {
        const result = await this.inner.plan({ ...input, signal });
        this.checkBilling(
          request.finish('ok', {
            usage: result.usage,
            toolCalls: result.calls.map((c) => c.name),
          }),
        );
        return result;
      } catch (error) {
        await this.recover(error, request, attempt, timeout);
      }
    }
  }

  async *stream(input: Parameters<LlmProvider['stream']>[0]): AsyncGenerator<string, Usage> {
    for (let attempt = 0; ; attempt += 1) {
      const request = await this.begin('answer');
      const { signal, timeout } = this.limit(input.signal);
      let ttftMs: number | undefined;
      try {
        const generator = this.inner.stream({ ...input, signal });
        let next = await generator.next();
        while (!next.done) {
          ttftMs ??= request.elapsed();
          yield next.value;
          next = await generator.next();
        }
        this.checkBilling(request.finish('ok', { usage: next.value, ttftMs }));
        return next.value;
      } catch (error) {
        // Text already shown cannot be taken back, so a broken stream is final.
        await this.recover(error, request, ttftMs === undefined ? attempt : Infinity, timeout);
      }
    }
  }

  private limit(outer?: AbortSignal) {
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs);
    return { timeout, signal: outer ? AbortSignal.any([outer, timeout]) : timeout };
  }

  /** Wait for a free place in the rate limit, then count the request. */
  private async begin(purpose: ApiRequest['purpose']) {
    if (this.stopped) throw new RunStoppedError(this.stopped);
    if (this.remainingRequests <= 0) throw this.stop('request_budget');
    await this.wait(this.nextStart - this.clock.now());
    const startedAt = this.clock.now();
    this.nextStart = startedAt + 60_000 / this.options.requestsPerMinute;
    this.totalRequests += 1;
    const { ledger } = this.options;
    const id = randomUUID();
    ledger?.start({ id, run: this.runId, caseId: this.caseId, purpose });
    this.onRequest?.();
    const elapsed = () => Math.round(this.clock.now() - startedAt);
    return {
      elapsed,
      finish: (outcome: ApiRequest['outcome'], { usage, ttftMs, toolCalls }: Outcome = {}) => {
        const request: ApiRequest = {
          purpose,
          outcome,
          latencyMs: elapsed(),
          ttftMs: ttftMs ?? null,
          toolCalls: toolCalls ?? [],
          inputTokens: usage?.inputTokens ?? null,
          cachedInputTokens: usage?.cachedInputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
          reasoningTokens: usage?.reasoningTokens ?? null,
          finishReason: usage?.finishReason ?? null,
          requestedModel: this.model,
          returnedModel: usage?.model ?? null,
          reportedCost: usage?.reportedCost ?? null,
          rawUsage: usage?.raw ?? null,
        };
        this.requests.push(request);
        ledger?.finish(id, request);
        // An empty reply is a paid answer of a working setup, and a failure of its case.
        if (outcome === 'ok' || outcome === 'empty_reply') this.setupVerified = true;
        return request;
      },
    };
  }

  /** Every reply is charged, also an empty one, so every reply must be what was agreed. */
  private checkBilling(request: ApiRequest): void {
    const problem = this.options.strictBilling ? this.billingProblem(request) : null;
    if (problem) throw this.stop('unexpected_billing', problem);
  }

  /** Signs that a request was not billed as agreed: another model, no count, or no limit. */
  private billingProblem(request: ApiRequest): string | null {
    const { returnedModel: model, outputTokens } = request;
    // A dated snapshot such as "model-2026-02-16" is the requested model.
    if (model !== null && model !== this.model && !model.startsWith(`${this.model}-20`))
      return `requested ${this.model}, but the reply came from ${model}`;
    // A prompt is never empty, so zero input tokens are a missing count too.
    if (!request.inputTokens || outputTokens === null) return 'the reply has no token counts';
    const limit = this.options.maxOutputTokens;
    if (limit !== undefined && outputTokens > limit)
      return `the reply has ${outputTokens} output tokens, the limit was ${limit}`;
    return null;
  }

  /** End the run for a reason that the caller found. */
  end(reason: StopReason, detail: string | null = null): void {
    this.stop(reason, detail);
  }

  /** Return after waiting if the request should be repeated; otherwise throw. */
  private async recover(
    error: unknown,
    request: { finish: (outcome: ApiRequest['outcome'], details?: Outcome) => ApiRequest },
    attempt: number,
    timeout: AbortSignal,
  ): Promise<void> {
    // Raised by `checkBilling` after a successful request, which is already recorded.
    if (error instanceof RunStoppedError) throw error;
    const failure: ProviderFailure = timeout.aborted
      ? { kind: 'timeout', status: null, dailyQuota: false, retryAfterMs: null }
      : classifyProviderError(error);
    const record = request.finish(failure.kind, {
      usage: error instanceof EmptyReplyError ? error.usage : undefined,
    });
    if (failure.kind === 'empty_reply') this.checkBilling(record);
    const detail = describe(error, failure.status, this.options.secrets ?? []);
    if (failure.dailyQuota) throw this.stop('daily_quota', detail);
    // A wrong key, or a first request that is rejected, would fail every case alike: a
    // setup problem, not a result. Later rejections belong to the case that caused them.
    const { strictBilling } = this.options;
    if (failure.kind === 'auth' || failure.kind === 'insufficient_credit')
      throw this.stop(failure.kind, detail);
    if (failure.kind === 'invalid_request' && (strictBilling || !this.setupVerified))
      throw this.stop('invalid_request', detail);
    // Part of a reply arrived, or something that is not a reply, and nothing says what it costs.
    if (strictBilling && (attempt === Infinity || (failure.kind === 'other' && !failure.status)))
      throw this.stop('unexpected_billing', `a reply broke off without token counts, ${detail}`);
    if (strictBilling && !this.setupVerified && failure.kind !== 'rate_limit')
      throw this.stop('provider_unavailable', `${failure.kind}, ${detail}`);

    const wait = failure.retryAfterMs ?? 5_000 * 2 ** Math.min(attempt, 10);
    if (
      RETRYABLE.has(failure.kind) &&
      attempt < this.options.maxRetries &&
      wait <= MAX_RETRY_WAIT_MS
    ) {
      await this.wait(wait);
      return;
    }
    if (failure.kind === 'rate_limit') throw this.stop('rate_limit', detail);
    throw timeout.aborted
      ? new ProviderUnavailableError('request timed out', new DOMException('', 'TimeoutError'))
      : error;
  }

  private async wait(ms: number) {
    if (ms <= 0) return;
    this.waitedMs += ms;
    await this.clock.sleep(ms);
  }

  private stop(reason: StopReason, detail: string | null = null) {
    this.stopped = reason;
    this.stopDetail = detail;
    return new RunStoppedError(reason);
  }
}

/**
 * Block every `fetch` to a host that is not listed and count the rest, as an
 * independent check on what a live run really contacts.
 */
export function installNetworkGuard(allowedHosts: readonly string[]) {
  const original = globalThis.fetch;
  const counts: Record<string, number> = {};
  const blocked: Record<string, number> = {};
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    // Local model files are read through file: or blob: URLs.
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      if (!allowedHosts.includes(url.hostname)) {
        blocked[url.hostname] = (blocked[url.hostname] ?? 0) + 1;
        return Promise.reject(new Error(`Blocked request to ${url.hostname}`));
      }
      counts[url.hostname] = (counts[url.hostname] ?? 0) + 1;
    }
    return original(input, init);
  };
  return {
    counts,
    blocked,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}
