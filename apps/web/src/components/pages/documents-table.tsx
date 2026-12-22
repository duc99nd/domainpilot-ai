'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { DomainId } from '@careguide/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { api, errorMessage } from '@/lib/api';
import { sourceHref } from '@/lib/domain';
import { formatDateTime, languageName } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';
import { NativeSelect } from './native-select';

export interface KnowledgeDocument {
  id: string;
  sourcePath: string;
  title: string;
  language: string;
  docType: string;
  clinic: { name: string; slug: string } | null;
  chunks: number;
  contentHash: string;
  chunkConfig: string;
  updatedAt: string;
  embeddings: Array<{ model: string; chunks: number }>;
}

interface DetailResponse extends Omit<KnowledgeDocument, 'chunks'> {
  chunks: Array<{
    id: string;
    chunkIndex: number;
    heading: string;
    content: string;
    tokenCount: number;
  }>;
}

export function DocumentsTable({
  domain,
  documents,
}: {
  domain: DomainId;
  documents: KnowledgeDocument[];
}) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const params = useSearchParams();
  const openId = params.get('doc');
  const [language, setLanguage] = useState('');
  const [docType, setDocType] = useState('');
  const [detail, setDetail] = useState<DetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const docTypes = useMemo(() => [...new Set(documents.map((d) => d.docType))].sort(), [documents]);
  const rows = useMemo(
    () =>
      documents.filter(
        (d) => (!language || d.language === language) && (!docType || d.docType === docType),
      ),
    [documents, language, docType],
  );

  useEffect(() => {
    if (!openId) return;
    let cancelled = false;
    api<DetailResponse>(`/knowledge/documents/${encodeURIComponent(openId)}?domain=${domain}`)
      .then((d) => !cancelled && setDetail(d))
      .catch((err) => !cancelled && setError(errorMessage(err, t.errors)));
    return () => {
      cancelled = true;
      setDetail(null);
      setError(null);
    };
  }, [domain, openId, t.errors]);

  const open = (id: string) => router.replace(sourceHref(domain, id), { scroll: false });
  const close = () => router.replace(sourceHref(domain), { scroll: false });

  return (
    <section aria-labelledby="docs-title" className="rounded-lg border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="docs-title" className="text-lg font-semibold">
            {t.sources.documents}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t.sourcesPage.docCount(rows.length, documents.length)}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="d-lang">{t.sources.filterLanguage}</Label>
            <NativeSelect
              id="d-lang"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-36"
            >
              <option value="">{t.sourcesPage.anyLanguage}</option>
              <option value="vi">Tiếng Việt</option>
              <option value="en">English</option>
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="d-type">{t.sources.filterType}</Label>
            <NativeSelect
              id="d-type"
              value={docType}
              onChange={(e) => setDocType(e.target.value)}
              className="w-48"
            >
              <option value="">{t.sourcesPage.anyType}</option>
              {docTypes.map((type) => (
                <option key={type} value={type}>
                  {t.pages.docTypes[type] ?? type}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="documents-table">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">
                {t.sourcesPage.document}
              </th>
              {domain === 'healthcare' && (
                <th scope="col" className="py-2 pr-3 font-medium">
                  {t.sourcesPage.clinic}
                </th>
              )}
              <th scope="col" className="py-2 pr-3 font-medium">
                {t.sourcesPage.type}
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                {t.sources.chunks}
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                {t.sources.embeddings}
              </th>
              <th scope="col" className="py-2 font-medium">
                {t.sourcesPage.hash}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id} className="border-b align-top last:border-0">
                <td className="py-2 pr-3">
                  <Button
                    variant="link"
                    className="h-auto p-0 text-left whitespace-normal"
                    onClick={() => open(d.id)}
                  >
                    {d.title}
                  </Button>
                  <div className="font-mono text-xs break-all text-muted-foreground">
                    {d.sourcePath}
                  </div>
                </td>
                {domain === 'healthcare' && (
                  <td className="py-2 pr-3">{d.clinic?.name ?? t.sources.general}</td>
                )}
                <td className="py-2 pr-3">
                  <div className="flex flex-wrap gap-1">
                    <Badge variant="secondary">{t.pages.docTypes[d.docType] ?? d.docType}</Badge>
                    <Badge variant="outline">{languageName(d.language, locale)}</Badge>
                  </div>
                </td>
                <td className="py-2 pr-3 text-right">{d.chunks}</td>
                <td className="py-2 pr-3">
                  {d.embeddings.length === 0 ? (
                    <span className="text-muted-foreground">{t.sources.noEmbeddings}</span>
                  ) : (
                    d.embeddings.map((e) => (
                      <div key={e.model} className="text-xs">
                        {e.model} ({e.chunks})
                      </div>
                    ))
                  )}
                </td>
                <td className="py-2 font-mono text-xs">{d.contentHash.slice(0, 8)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">{t.sourcesPage.noDocs}</p>
        )}
      </div>

      <Dialog open={Boolean(openId)} onOpenChange={(next) => !next && close()}>
        <DialogContent
          className="max-h-[85vh] overflow-y-auto sm:max-w-2xl"
          data-testid="document-dialog"
        >
          <DialogHeader>
            <DialogTitle>{detail?.title ?? t.sourcesPage.docChunks}</DialogTitle>
            <DialogDescription>
              {detail ? (
                <>
                  <span className="font-mono">{detail.sourcePath}</span> · {t.sourcesPage.updated}:{' '}
                  {formatDateTime(detail.updatedAt, locale)} · {t.sourcesPage.chunkConfig}:{' '}
                  <code>{detail.chunkConfig}</code>
                </>
              ) : (
                t.sourcesPage.docChunks
              )}
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : !detail ? (
            <div className="grid gap-2" aria-busy="true">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : (
            <ol className="grid gap-3">
              {detail.chunks.map((c) => (
                <li key={c.id} className="rounded-md border p-3">
                  <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">
                      #{c.chunkIndex} · {c.heading}
                    </span>
                    <span>
                      {c.tokenCount} {t.sourcesPage.tokens}
                    </span>
                  </div>
                  <p className="text-sm whitespace-pre-line">{c.content}</p>
                </li>
              ))}
            </ol>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
