import type { Metadata } from 'next';
import Link from 'next/link';
import { FlaskConical } from 'lucide-react';
import {
  HeldOutBadge,
  MetricBars,
  MockBadge,
  isMockRun,
  isHeldOut,
  type EvalRun,
} from '@/components/pages/eval-bits';
import { PageHeader } from '@/components/pages/page-header';
import { Badge } from '@/components/ui/badge';
import { serverApi } from '@/lib/server-api';
import { formatDateTime } from '@/lib/format';
import { getDictionary } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.evaluations.title };
}

export default async function EvaluationsPage() {
  const { t, locale } = await getDictionary();
  const runs = await serverApi<EvalRun[]>('/evaluations/runs').catch(() => null);
  const sorted = [...(runs ?? [])].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const latest = new Map<string, EvalRun>();
  for (const run of sorted) {
    const key = `${run.domain}:${run.suite}:${run.mode}:${isHeldOut(run.datasetVersion)}`;
    if (!latest.has(key)) latest.set(key, run);
  }

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 pb-16">
      <PageHeader title={t.evaluations.title} />
      <p
        role="note"
        className="flex items-start gap-2 rounded-lg border-2 border-primary/30 bg-secondary/50 p-4 text-sm"
        data-testid="eval-honesty"
      >
        <FlaskConical className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
        {t.evaluations.subtitle}
      </p>
      {!runs ? (
        <p role="alert" className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
          {t.pages.loadFailed}
        </p>
      ) : sorted.length === 0 ? (
        <div
          className="rounded-lg border bg-card p-8 text-center text-muted-foreground"
          data-testid="eval-empty"
        >
          {t.evaluations.empty}
        </div>
      ) : (
        <>
          <section aria-labelledby="latest" className="grid gap-3">
            <h2 id="latest" className="text-lg font-semibold">
              {t.evaluationsPage.latest}
            </h2>
            <div className="grid gap-4 md:grid-cols-2">
              {[...latest.values()].map((run) => (
                <article
                  key={run.id}
                  className="rounded-lg border bg-card p-4"
                  data-testid="eval-latest-card"
                >
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold">
                      <Link href={`/evaluations/${run.id}`} className="hover:underline">
                        {run.suite} · {run.mode}
                      </Link>
                    </h3>
                    <Badge variant="secondary">{t.domains[run.domain].name}</Badge>
                    <MockBadge mode={run.mode} t={t} />
                    <HeldOutBadge datasetVersion={run.datasetVersion} t={t} />
                  </div>
                  <p className="mb-3 text-xs text-muted-foreground">
                    {run.datasetVersion} · {run.caseCount} {t.evaluations.cases.toLowerCase()} ·{' '}
                    {formatDateTime(run.startedAt, locale)}
                  </p>
                  {isMockRun(run.mode) && (
                    <p className="mb-3 text-xs text-muted-foreground">
                      {t.evaluations.mockWarning}
                    </p>
                  )}
                  <MetricBars metrics={run.metrics} empty={t.evaluationsPage.noMetrics} />
                </article>
              ))}
            </div>
          </section>
          <section aria-labelledby="all-runs" className="rounded-lg border bg-card p-4">
            <h2 id="all-runs" className="mb-3 text-lg font-semibold">
              {t.evaluationsPage.allRuns}
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="eval-runs">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t.evaluations.suite}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t.evaluations.mode}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t.evaluationsPage.category}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t.evaluationsPage.datasetVersion}
                    </th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">
                      {t.evaluations.cases}
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      {t.evaluations.when}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((run) => (
                    <tr key={run.id} className="border-b last:border-0">
                      <td className="py-2 pr-3">
                        <Link
                          href={`/evaluations/${run.id}`}
                          className="font-medium hover:underline"
                        >
                          {t.domains[run.domain].name} · {run.suite}
                        </Link>
                      </td>
                      <td className="py-2 pr-3">
                        <span className="inline-flex items-center gap-1.5">
                          {run.mode}
                          {isMockRun(run.mode) && (
                            <Badge variant="outline">{t.assistant.source.rules.label}</Badge>
                          )}
                        </span>
                      </td>
                      <td className="py-2 pr-3">{run.category ?? '—'}</td>
                      <td className="py-2 pr-3">{run.datasetVersion}</td>
                      <td className="py-2 pr-3 text-right">{run.caseCount}</td>
                      <td className="py-2 whitespace-nowrap">
                        {formatDateTime(run.startedAt, locale)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
