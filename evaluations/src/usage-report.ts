import type { LedgerEntry } from './ledger.js';

const sum = (values: Array<number | null>) => {
  const known = values.filter((v) => v !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
};

export interface UsageTotals {
  requests: number;
  /** Requests whose reply had no token counts; the sums below do not cover them. */
  withoutUsage: number;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  /** Null unless every reply reports a cost: a partial sum would look like the total. */
  reportedCost: number | null;
}

function totals(entries: LedgerEntry[]): UsageTotals {
  return {
    requests: entries.length,
    withoutUsage: entries.filter((e) => e.inputTokens === null).length,
    inputTokens: sum(entries.map((e) => e.inputTokens)),
    cachedInputTokens: sum(entries.map((e) => e.cachedInputTokens)),
    outputTokens: sum(entries.map((e) => e.outputTokens)),
    reasoningTokens: sum(entries.map((e) => e.reasoningTokens)),
    reportedCost: entries.some((e) => e.reportedCost === null)
      ? null
      : sum(entries.map((e) => e.reportedCost)),
  };
}

/** Token use per case and per purpose. Says nothing about credit, which only the provider knows. */
export function summarizeUsage(entries: LedgerEntry[]) {
  const group = (key: (e: LedgerEntry) => string) =>
    Object.fromEntries(
      [...new Set(entries.map(key))].map((k) => [k, totals(entries.filter((e) => key(e) === k))]),
    );
  return {
    total: totals(entries),
    byCase: group((e) => e.caseId ?? 'none'),
    byPurpose: group((e) => e.purpose),
  };
}
