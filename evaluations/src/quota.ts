import {
  EmptyReplyError,
  ProviderUnavailableError,
  classifyProviderError,
  type LlmProvider,
  type ProviderFailure,
  type Usage,
} from '@careguide/ai';
import type { ProviderErrorKind } from '@careguide/shared';

export interface QuotaOptions {
  /** Upper bound on requests per minute; requests are spaced evenly, never sent in bursts. */
  requestsPerMinute: number;
  /** Hard cap on requests for this process, retries included. */
  maxRequests: number;
  /** Limit for one request, not counting time spent waiting for the rate limit. */
  requestTimeoutMs: number;
  /** Extra attempts after a rate limit, a server error or a network failure. */
  maxRetries: number;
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
}

/** Why no further request may be sent in this run. */
export type StopReason =
  'daily_quota' | 'rate_limit' | 'request_budget' | 'auth' | 'invalid_request';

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
function describe(error: unknown, status: number | null): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const message = cause instanceof Error ? cause.message : String(cause);
  return `HTTP ${status ?? '?'}: ${message}`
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
        request.finish('ok', result.usage);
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
      let started = false;
      try {
        const generator = this.inner.stream({ ...input, signal });
        let next = await generator.next();
        while (!next.done) {
          started = true;
          yield next.value;
          next = await generator.next();
        }
        request.finish('ok', next.value);
        return next.value;
      } catch (error) {
        // Text already shown cannot be taken back, so a broken stream is final.
        await this.recover(error, request, started ? Infinity : attempt, timeout);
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
    return {
      finish: (outcome: ApiRequest['outcome'], usage?: Usage) => {
        if (outcome === 'ok') this.setupVerified = true;
        this.requests.push({
          purpose,
          outcome,
          latencyMs: Math.round(this.clock.now() - startedAt),
          inputTokens: usage?.inputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
          finishReason: usage?.finishReason ?? null,
        });
      },
    };
  }

  /** Return after waiting if the request should be repeated; otherwise throw. */
  private async recover(
    error: unknown,
    request: { finish: (outcome: ApiRequest['outcome'], usage?: Usage) => void },
    attempt: number,
    timeout: AbortSignal,
  ): Promise<void> {
    const failure: ProviderFailure = timeout.aborted
      ? { kind: 'timeout', status: null, dailyQuota: false, retryAfterMs: null }
      : classifyProviderError(error);
    request.finish(failure.kind, error instanceof EmptyReplyError ? error.usage : undefined);
    const detail = describe(error, failure.status);
    if (failure.dailyQuota) throw this.stop('daily_quota', detail);
    // A wrong key, or a first request that is rejected, would fail every case alike: a
    // setup problem, not a result. Later rejections belong to the case that caused them.
    if (failure.kind === 'auth' || (failure.kind === 'invalid_request' && !this.setupVerified))
      throw this.stop(failure.kind, detail);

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
