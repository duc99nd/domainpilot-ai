import type { DomainId } from '@careguide/shared';
import { Badge } from '@/components/ui/badge';
import type { Dictionary } from '@/lib/i18n/dictionaries';

export interface EvalRun {
  id: string;
  domain: DomainId;
  suite: string;
  mode: string;
  category: string | null;
  datasetVersion: string;
  caseCount: number;
  metrics: Record<string, number | null>;
  startedAt: string;
  finishedAt: string | null;
  cases?: Array<{
    id: string;
    category: string;
    language: string;
    passed: boolean;
    input?: string;
    details?: Record<string, unknown>;
  }>;
}

/** Ratios (0-1) render as percentages, `*Ms` keys as milliseconds, counts and the rest raw. */
export function MetricBars({
  metrics,
  empty,
}: {
  metrics: Record<string, number | null>;
  empty: string;
}) {
  const entries = Object.entries(metrics);
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <dl className="grid gap-3">
      {entries.map(([key, value]) => {
        const isMs = key.endsWith('Ms');
        const isCount = key === 'k' || /(Cases|Turns|Tokens|Requests)$/.test(key);
        const isRatio = !isMs && !isCount && value !== null && value >= 0 && value <= 1;
        const text =
          value === null
            ? '—'
            : isMs
              ? `${Math.round(value)} ms`
              : isRatio
                ? `${(value * 100).toFixed(1)}%`
                : String(value);
        return (
          <div key={key}>
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <dt className="min-w-0 break-words text-muted-foreground">{key}</dt>
              <dd className="font-semibold tabular-nums">{text}</dd>
            </div>
            {isRatio && value !== null && (
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary" aria-hidden>
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${value * 100}%` }}
                />
              </div>
            )}
          </div>
        );
      })}
    </dl>
  );
}

/** `mock`, or `mock-hybrid` for the mock pipeline with another retrieval mode. */
export function isMockRun(mode: string): boolean {
  return mode === 'mock' || mode.startsWith('mock-');
}

export function MockBadge({ mode, t }: { mode: string; t: Dictionary }) {
  if (!isMockRun(mode)) return null;
  return (
    <Badge variant="outline" title={t.evaluations.mockWarning}>
      {t.assistant.source.rules.label}
    </Badge>
  );
}

export function isHeldOut(datasetVersion: string): boolean {
  return datasetVersion.includes('heldout');
}

export function HeldOutBadge({ datasetVersion, t }: { datasetVersion: string; t: Dictionary }) {
  if (!isHeldOut(datasetVersion)) return null;
  return (
    <Badge variant="secondary" title={t.evaluationsPage.heldOutHint}>
      {t.evaluationsPage.heldOut}
    </Badge>
  );
}
