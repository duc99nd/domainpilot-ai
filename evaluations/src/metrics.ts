/** Pure metric helpers shared by the evaluation suites. */

/** Document stem: `clinics/moc-lan/parking.en.md` → `clinics/moc-lan/parking`. */
export function stem(sourcePath: string): string {
  return sourcePath.replace(/\.(vi|en)\.md$/, '').replace(/\.md$/, '');
}

/** Share of relevant stems that appear in the top-k ranked stems. */
export function recallAtK(ranked: string[], relevant: string[], k: number): number {
  if (relevant.length === 0) return 0;
  const top = new Set(ranked.slice(0, k));
  return relevant.filter((r) => top.has(r)).length / relevant.length;
}

/** Share of the top-k results (chunks) whose stem is relevant. Divides by k, the usual definition. */
export function precisionAtK(ranked: string[], relevant: string[], k: number): number {
  if (k <= 0) return 0;
  const wanted = new Set(relevant);
  return ranked.slice(0, k).filter((r) => wanted.has(r)).length / k;
}

/** 1 / rank of the first relevant result, 0 when none is relevant. */
export function reciprocalRank(ranked: string[], relevant: string[]): number {
  const wanted = new Set(relevant);
  const index = ranked.findIndex((r) => wanted.has(r));
  return index === -1 ? 0 : 1 / (index + 1);
}

export function mean(values: number[]): number | null {
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

/** Nearest-rank percentile (p in 0–100). */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1]!;
}

/** True when every key in `expected` has the same value in `actual`. */
export function subsetMatches(
  expected: Record<string, unknown>,
  actual: Record<string, unknown> | null | undefined,
): boolean {
  if (!actual) return false;
  return Object.entries(expected).every(([key, value]) => actual[key] === value);
}

/** Order-insensitive multiset equality of tool names. */
export function sameTools(expected: string[], actual: string[]): boolean {
  if (expected.length !== actual.length) return false;
  const a = [...expected].sort();
  const b = [...actual].sort();
  return a.every((name, i) => name === b[i]);
}

export function round(value: number | null, digits = 4): number | null {
  return value === null ? null : Number(value.toFixed(digits));
}
