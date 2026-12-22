'use client';

import Link from 'next/link';
import { FileText } from 'lucide-react';
import type { Citation, DomainId } from '@careguide/shared';
import { sourceHref } from '@/lib/domain';
import { languageName } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';

export function CitationsList({
  citations,
  anchorPrefix,
  domain,
}: {
  citations: Citation[];
  anchorPrefix: string;
  domain: DomainId;
}) {
  const { t, locale } = useI18n();
  if (citations.length === 0) return null;
  return (
    <section
      data-testid="citations"
      aria-label={t.cards.sources}
      className="rounded-lg border bg-muted/30 p-3"
    >
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {t.cards.sources}
      </h3>
      <ol className="grid gap-2">
        {citations.map((c) => (
          <li key={c.chunkId} id={`${anchorPrefix}-${c.index}`} className="flex gap-2 text-sm">
            <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded bg-primary/10 text-xs font-semibold text-primary">
              {c.index}
            </span>
            <div className="min-w-0">
              <Link
                href={sourceHref(domain, c.documentId)}
                className="flex items-center gap-1 font-medium hover:underline"
              >
                <FileText className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">
                  {c.title}
                  {c.heading && c.heading !== c.title ? ` › ${c.heading}` : ''}
                </span>
              </Link>
              <p className="line-clamp-2 text-xs text-muted-foreground">{c.snippet}</p>
              <p className="text-[11px] text-muted-foreground">
                {domain === 'healthcare' && `${c.clinicName ?? t.sources.general} · `}
                {t.pages.docTypes[c.docType] ?? c.docType} · {languageName(c.language, locale)}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
