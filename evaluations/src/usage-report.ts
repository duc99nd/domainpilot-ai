import type { LedgerRequest } from './ledger.js';
import type { ApiRequest } from './quota.js';

/** A sum over requests. Incomplete if some did not report the value: then it is a minimum. */
export interface Amount {
  /** Null when no request reported the value, which is not the same as zero. */
  known: number | null;
  complete: boolean;
}

export interface UsageTotals {
  requests: number;
  /** Sent, but the process ended before the result was recorded. */
  unfinished: number;
  inputTokens: Amount;
  cachedInputTokens: Amount;
  outputTokens: Amount;
  reasoningTokens: Amount;
  reportedCost: Amount;
}

function totals(requests: LedgerRequest[]): UsageTotals {
  const sum = (
    key: Exclude<keyof UsageTotals, 'requests' | 'unfinished'> & keyof ApiRequest,
  ): Amount => {
    const values = requests.map((r) => r.result?.[key] ?? null);
    const known = values.filter((v) => v !== null);
    return {
      known: known.length === 0 ? null : known.reduce((a, b) => a + b, 0),
      complete: known.length === values.length,
    };
  };
  return {
    requests: requests.length,
    unfinished: requests.filter((r) => r.result === null).length,
    inputTokens: sum('inputTokens'),
    cachedInputTokens: sum('cachedInputTokens'),
    outputTokens: sum('outputTokens'),
    reasoningTokens: sum('reasoningTokens'),
    reportedCost: sum('reportedCost'),
  };
}

/** Token use per case and per purpose. Says nothing about credit, which only the provider knows. */
export function summarizeUsage(requests: LedgerRequest[]) {
  const group = (key: (r: LedgerRequest) => string) =>
    Object.fromEntries(
      [...new Set(requests.map(key))].map((k) => [k, totals(requests.filter((r) => key(r) === k))]),
    );
  return {
    total: totals(requests),
    byCase: group((r) => r.caseId ?? 'none'),
    byPurpose: group((r) => r.purpose),
  };
}

const show = ({ known, complete }: Amount) =>
  known === null ? 'unknown' : complete ? String(known) : `at least ${known}`;

function row(name: string, use: UsageTotals): string {
  return (
    `  ${name.padEnd(18)} ${use.requests} requests, input ${show(use.inputTokens)} ` +
    `(cached ${show(use.cachedInputTokens)}), output ${show(use.outputTokens)} ` +
    `(reasoning ${show(use.reasoningTokens)}), reported cost ${show(use.reportedCost)}`
  );
}

/** Usage of one invocation, apart from everything that was sent to the gateway before it. */
export function describeUsage(
  { requests, unreadable }: { requests: LedgerRequest[]; unreadable: number },
  run: string | null,
): string[] {
  const current = requests.filter((r) => r.run === run);
  const earlier = requests.filter((r) => r.run !== run);
  const lines: string[] = [];
  if (run !== null) {
    lines.push(`Gateway usage of this invocation: ${current.length} requests`);
    if (current.length > 0) {
      const { total, byCase, byPurpose } = summarizeUsage(current);
      for (const [name, use] of Object.entries({ ...byCase, ...byPurpose }))
        lines.push(row(name, use));
      lines.push(row('total', total));
    }
  }
  lines.push(`Gateway usage of earlier invocations: ${earlier.length} requests`);
  if (earlier.length > 0) lines.push(row('total', summarizeUsage(earlier).total));
  lines.push(`Requests that count against the budget: ${requests.length + unreadable}`);

  const unfinished = requests.filter((r) => r.result === null);
  if (unfinished.length > 0) {
    lines.push(
      `${unfinished.length} requests were sent but have no recorded result. They may have been charged:`,
    );
    for (const r of unfinished) lines.push(`  ${r.at} ${r.caseId ?? 'none'} ${r.purpose}`);
  }
  if (unreadable > 0)
    lines.push(`${unreadable} ledger entries are damaged; each counts as one request.`);
  lines.push('Token counts come from the replies. Only the provider knows what was charged.');
  return lines;
}
