'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';
import type { Citation, DomainId } from '@careguide/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n/client';
import { NativeSelect } from './native-select';

type RetrievalResult = Citation & { termCoverage: number | null; similarity: number | null };
interface SearchResponse {
  requestedMode: string;
  mode: string;
  description: string;
  latencyMs: number;
  vectorAvailable: boolean;
  results: RetrievalResult[];
}

const pct = (value: number | null) => (value === null ? '—' : `${Math.round(value * 100)}%`);

export function RetrievalPanel({ domain }: { domain: DomainId }) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState('hybrid');
  const [language, setLanguage] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(event: FormEvent) {
    event.preventDefault();
    if (!query.trim()) return;
    setState('loading');
    setError(null);
    try {
      const params = new URLSearchParams({ domain, q: query.trim(), mode, k: '8' });
      if (language) params.set('language', language);
      setResponse(await api<SearchResponse>(`/knowledge/search?${params}`));
      setState('idle');
    } catch (err) {
      setError(errorMessage(err, t.errors));
      setState('error');
    }
  }

  return (
    <section
      aria-labelledby="try-title"
      data-testid="retrieval-panel"
      className="rounded-lg border bg-card p-4"
    >
      <h2 id="try-title" className="mb-3 text-lg font-semibold">
        {t.sources.tryTitle}
      </h2>
      <form onSubmit={run} className="grid gap-3 sm:grid-cols-[1fr_11rem_10rem_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="r-query">{t.sources.query}</Label>
          <Input
            id="r-query"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.sourcesPage.exampleQuery[domain]}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="r-mode">{t.sources.mode}</Label>
          <NativeSelect id="r-mode" value={mode} onChange={(e) => setMode(e.target.value)}>
            {Object.entries(t.sourcesPage.modes).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="r-lang">{t.sources.filterLanguage}</Label>
          <NativeSelect id="r-lang" value={language} onChange={(e) => setLanguage(e.target.value)}>
            <option value="">{t.sourcesPage.anyLanguage}</option>
            <option value="vi">Tiếng Việt</option>
            <option value="en">English</option>
          </NativeSelect>
        </div>
        <Button
          type="submit"
          disabled={state === 'loading' || !query.trim()}
          data-testid="retrieval-run"
        >
          <Search aria-hidden />
          {t.sources.run}
        </Button>
      </form>

      <div className="mt-4" aria-live="polite">
        {state === 'loading' && (
          <div className="grid gap-2" aria-busy="true">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}
        {state === 'error' && (
          <p role="alert" className="text-sm text-destructive">
            {t.sourcesPage.searchFailed} {error}
          </p>
        )}
        {response && state === 'idle' && (
          <div className="grid gap-3" data-testid="retrieval-results">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>{t.sourcesPage.resultsCount(response.results.length)}</span>
              <span>
                {t.sourcesPage.latency}: {response.latencyMs} ms
              </span>
              <span>
                {t.sourcesPage.effectiveMode}: <code>{response.description}</code>
              </span>
            </div>
            {!response.vectorAvailable && (
              <p
                role="status"
                className="rounded-md border border-dashed bg-secondary/50 p-2 text-sm"
                data-testid="vector-unavailable"
              >
                {t.sources.vectorUnavailable}
              </p>
            )}
            {response.results.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t.sourcesPage.noResults}</p>
            ) : (
              <ol className="grid gap-2">
                {response.results.map((r, i) => (
                  <li
                    key={r.chunkId}
                    className="rounded-md border p-3"
                    data-testid="retrieval-result"
                  >
                    <div className="flex items-start gap-2">
                      <span
                        className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold"
                        aria-label={`${t.sourcesPage.rank} ${i + 1}`}
                      >
                        {i + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <Link
                          href={`/sources?doc=${r.documentId}`}
                          scroll={false}
                          className="font-medium hover:underline"
                        >
                          {r.title} <span className="text-muted-foreground">› {r.heading}</span>
                        </Link>
                        <p className="mt-1 text-sm text-muted-foreground">{r.snippet}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                          <Badge variant="secondary">
                            {t.pages.docTypes[r.docType] ?? r.docType}
                          </Badge>
                          <Badge variant="outline">{r.language}</Badge>
                          {domain === 'healthcare' && (
                            <Badge variant="outline">{r.clinicName ?? t.sources.general}</Badge>
                          )}
                          <span className="text-muted-foreground">
                            {t.sourcesPage.score}: {r.score.toFixed(2)}
                          </span>
                          <span className="text-muted-foreground">
                            {t.sources.coverage}: {pct(r.termCoverage)}
                          </span>
                          <span className="text-muted-foreground">
                            {t.sources.similarity}:{' '}
                            {r.similarity === null ? '—' : r.similarity.toFixed(3)}
                          </span>
                        </div>
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
