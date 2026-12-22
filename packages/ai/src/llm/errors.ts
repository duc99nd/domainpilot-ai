import type { ProviderErrorKind } from '@careguide/shared';

/** What went wrong with one request to a language-model provider. */
export interface ProviderFailure {
  kind: ProviderErrorKind;
  status: number | null;
  /** True when a daily quota is used up, so retrying today is pointless. */
  dailyQuota: boolean;
  /** Delay the provider asked for, if any. */
  retryAfterMs: number | null;
}

interface ErrorDetail {
  retryDelay?: unknown;
  violations?: Array<{ quotaId?: unknown }>;
}

/** The error and its causes, outermost first. */
function chain(error: unknown): Array<Record<string, unknown>> {
  const found: Array<Record<string, unknown>> = [];
  let current = error;
  while (typeof current === 'object' && current !== null && found.length < 5) {
    found.push(current as Record<string, unknown>);
    current = (current as { cause?: unknown }).cause;
  }
  return found;
}

function seconds(value: unknown): number | null {
  const match = typeof value === 'string' ? /^(\d+(?:\.\d+)?)s$/.exec(value) : null;
  return match ? Math.ceil(Number(match[1]) * 1000) : null;
}

const OUT_OF_CREDIT = /insufficient[_ ](\w+[_ ])?(quota|credits?|balance|funds)/i;

/**
 * Classify a provider error by HTTP status and structured details. Understands
 * Google's `QuotaFailure` and `RetryInfo`, OpenAI error codes, and the wording that
 * gateways use for an empty balance.
 */
export function classifyProviderError(error: unknown): ProviderFailure {
  const errors = chain(error);
  const status =
    errors.map((e) => e['status'] ?? e['statusCode']).find((s) => typeof s === 'number') ?? null;
  const details = errors.flatMap((e) =>
    Array.isArray(e['errorDetails']) ? (e['errorDetails'] as ErrorDetail[]) : [],
  );
  const messages = errors.map((e) => String(e['message'] ?? '')).join('\n');
  const hint = /retry in (\d+(?:\.\d+)?s)/i.exec(messages)?.[1];
  const retryAfterMs =
    details.map((d) => seconds(d.retryDelay)).find((ms) => ms !== null) ?? seconds(hint) ?? null;
  const dailyQuota = details.some((d) =>
    d.violations?.some((v) => /perday/i.test(String(v.quotaId ?? ''))),
  );
  const names = errors.map((e) => String(e['name'] ?? ''));
  const codes = errors.map((e) => String(e['code'] ?? ''));

  const kind = ((): ProviderErrorKind => {
    if (names.includes('EmptyReplyError') || names.includes('EmptyContentError'))
      return 'empty_reply';
    // OpenAI sends 429 for an empty balance, gateways also 402 or 403.
    if (status === 402 || OUT_OF_CREDIT.test([...codes, status === 403 ? messages : ''].join('\n')))
      return 'insufficient_credit';
    if (status === 429) return 'rate_limit';
    if (status === 401 || status === 403) return 'auth';
    if (status === 408 || status === 504 || names.includes('TimeoutError')) return 'timeout';
    if (status !== null && status >= 500) return 'server';
    if (status !== null && status >= 400)
      return /api key not valid/i.test(messages) ? 'auth' : 'invalid_request';
    if (names.includes('AbortError')) return 'timeout';
    if (/fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|network/i.test(messages)) return 'network';
    return 'other';
  })();
  return { kind, status, dailyQuota: kind === 'rate_limit' && dailyQuota, retryAfterMs };
}
