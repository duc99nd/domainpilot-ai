import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DocumentsTable, type KnowledgeDocument } from '@/components/pages/documents-table';
import { PageHeader } from '@/components/pages/page-header';
import { RetrievalPanel } from '@/components/pages/retrieval-panel';
import { serverApi } from '@/lib/api';
import { getDictionary } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.sources.title };
}

export default async function SourcesPage() {
  const { t } = await getDictionary();
  const documents = await serverApi<KnowledgeDocument[]>('/knowledge/documents').catch(() => null);
  return (
    <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 pb-16">
      <PageHeader title={t.sources.title} subtitle={t.sources.subtitle} />
      <RetrievalPanel />
      {documents ? (
        <Suspense>
          <DocumentsTable documents={documents} />
        </Suspense>
      ) : (
        <p role="alert" className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
          {t.pages.loadFailed}
        </p>
      )}
    </div>
  );
}
