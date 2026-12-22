import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import {
  HeldOutBadge,
  MetricBars,
  MockBadge,
  isMockRun,
  type EvalRun,
} from '@/components/pages/eval-bits';
import { PageHeader } from '@/components/pages/page-header';
import { Badge } from '@/components/ui/badge';
import { ApiError } from '@/lib/api';
import { serverApi } from '@/lib/server-api';
import { formatDateTime } from '@/lib/format';
import { getDictionary } from '@/lib/i18n/server';

type Params = Promise<{ id: string }>;

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.evaluations.title };
}

export default async function EvaluationDetailPage({ params }: { params: Params }) {
  const { id } = await params;
  const { t, locale } = await getDictionary();
  let run: EvalRun;
  try {
    run = await serverApi<EvalRun>(`/evaluations/runs/${encodeURIComponent(id)}`);
  } catch (err) {
    if (
      err instanceof ApiError &&
      (err.status === 404 || err.status === 400 || err.code === 'NOT_FOUND')
    )
      notFound();
    throw err;
  }
  const cases = run.cases ?? [];
  const passed = cases.filter((c) => c.passed).length;

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 pb-16">
      <div>
        <Link
          href="/evaluations"
          className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden />
          {t.evaluationsPage.back}
        </Link>
        <PageHeader
          title={`${run.suite} · ${run.mode}`}
          subtitle={`${run.category ? `${run.category} · ` : ''}${t.evaluationsPage.datasetVersion}: ${run.datasetVersion} · ${run.caseCount} ${t.evaluations.cases.toLowerCase()} · ${formatDateTime(run.startedAt, locale)}`}
        >
          <MockBadge mode={run.mode} t={t} />
          <HeldOutBadge datasetVersion={run.datasetVersion} t={t} />
        </PageHeader>
        {isMockRun(run.mode) && (
          <p className="text-sm text-muted-foreground">{t.evaluations.mockWarning}</p>
        )}
      </div>
      <section
        aria-labelledby="metrics"
        className="rounded-lg border bg-card p-4"
        data-testid="eval-metrics"
      >
        <h2 id="metrics" className="mb-3 text-lg font-semibold">
          {t.evaluations.metrics}
        </h2>
        <MetricBars metrics={run.metrics} empty={t.evaluationsPage.noMetrics} />
      </section>
      <section aria-labelledby="cases" className="rounded-lg border bg-card p-4">
        <h2 id="cases" className="text-lg font-semibold">
          {t.evaluations.perCase}
        </h2>
        {cases.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">{t.evaluationsPage.noCases}</p>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted-foreground">
              {t.evaluationsPage.passRate(passed, cases.length)}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="eval-cases">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      ID
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t.evaluationsPage.category}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t.evaluationsPage.language}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t.evaluationsPage.result}
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      {t.evaluationsPage.input}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {cases.map((c) => (
                    <tr key={c.id} className="border-b align-top last:border-0">
                      <td className="py-2 pr-3 font-mono text-xs">{c.id}</td>
                      <td className="py-2 pr-3">{c.category}</td>
                      <td className="py-2 pr-3">{c.language}</td>
                      <td className="py-2 pr-3">
                        <Badge variant={c.passed ? 'secondary' : 'destructive'}>
                          {c.passed ? t.evaluations.passed : t.evaluations.failed}
                        </Badge>
                      </td>
                      <td className="py-2">{c.input ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
