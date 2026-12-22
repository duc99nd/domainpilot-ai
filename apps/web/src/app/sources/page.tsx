import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DocumentsTable, type KnowledgeDocument } from '@/components/pages/documents-table';
import { PageHeader } from '@/components/pages/page-header';
import { RetrievalPanel } from '@/components/pages/retrieval-panel';
import { serverApi } from '@/lib/server-api';
import { pageDomain } from '@/lib/domain-server';
import { getDictionary } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.sources.title };
}

export default async function SourcesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { t } = await getDictionary();
  const domain = await pageDomain('/sources', searchParams);
  const documents = await serverApi<KnowledgeDocument[]>(
    `/knowledge/documents?domain=${domain}`,
  ).catch(() => null);
  return (
    <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 pb-16">
      <PageHeader
        title={`${t.sources.title}: ${t.domains[domain].name}`}
        subtitle={t.sources.subtitle}
      />
      <RetrievalPanel key={domain} domain={domain} />
      {documents ? (
        <Suspense>
          <DocumentsTable key={domain} domain={domain} documents={documents} />
        </Suspense>
      ) : (
        <p role="alert" className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
          {t.pages.loadFailed}
        </p>
      )}
    </div>
  );
}
