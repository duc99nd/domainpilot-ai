import type { Metadata } from 'next';
import Link from 'next/link';
import type { ClinicSummary, SearchResult } from '@careguide/shared';
import { ProviderCard } from '@/components/cards/provider-card';
import { DirectoryFilters, type FilterOptions } from '@/components/pages/directory-filters';
import { PageHeader } from '@/components/pages/page-header';
import { Button } from '@/components/ui/button';
import { serverApi } from '@/lib/server-api';
import { getDictionary } from '@/lib/i18n/server';

const PAGE_SIZE = 12;
const API_KEYS = [
  'specialty',
  'district',
  'clinic',
  'language',
  'consultationType',
  'date',
  'timeOfDay',
  'maxFee',
  'q',
  'sort',
];

type SearchParams = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.directory.title };
}

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

export default async function ProvidersPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const { t } = await getDictionary();
  const raw = await searchParams;
  const query = new URLSearchParams();
  for (const key of API_KEYS) {
    const value = first(raw[key]);
    if (value) query.set(key, value);
  }
  const page = Math.max(1, Number.parseInt(first(raw['page']), 10) || 1);
  query.set('page', String(page));
  query.set('pageSize', String(PAGE_SIZE));

  const [result, meta, clinics] = await Promise.all([
    serverApi<SearchResult>(`/providers?${query}`).catch(() => null),
    serverApi<{ specialties: FilterOptions['specialties']; districts: FilterOptions['districts'] }>(
      '/meta',
    ).catch(() => null),
    serverApi<ClinicSummary[]>('/clinics').catch(() => []),
  ]);

  const options: FilterOptions = {
    specialties: meta?.specialties ?? [],
    districts: meta?.districts ?? [],
    clinics: clinics.map((c) => ({ slug: c.slug, name: c.name })),
  };
  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;
  const pageHref = (target: number) => {
    const next = new URLSearchParams(query);
    next.delete('pageSize');
    next.set('page', String(target));
    return `/providers?${next}`;
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-16">
      <PageHeader title={t.directory.title} subtitle={t.directory.subtitle} />
      <DirectoryFilters options={options} />
      <div className="mt-6" data-testid="directory-results">
        {!result ? (
          <p
            role="alert"
            className="rounded-lg border bg-card p-6 text-center text-muted-foreground"
          >
            {t.pages.loadFailed}
          </p>
        ) : (
          <>
            <p
              className="mb-3 text-sm text-muted-foreground"
              aria-live="polite"
              data-testid="directory-count"
            >
              {t.directory.results(result.total)}
            </p>
            {result.items.length === 0 ? (
              <div
                className="rounded-lg border bg-card p-8 text-center"
                data-testid="directory-empty"
              >
                <p className="text-muted-foreground">{t.pages.noProviders}</p>
                <Button asChild variant="outline" className="mt-4">
                  <Link href="/providers">{t.directory.reset}</Link>
                </Button>
              </div>
            ) : (
              <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {result.items.map((provider) => (
                  <li key={provider.id} className="contents">
                    <ProviderCard provider={provider} />
                  </li>
                ))}
              </ul>
            )}
            {totalPages > 1 && (
              <nav
                className="mt-6 flex items-center justify-between gap-3"
                aria-label={t.common.page}
                data-testid="directory-pagination"
              >
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  aria-disabled={page <= 1}
                  className={page <= 1 ? 'pointer-events-none opacity-50' : ''}
                >
                  <Link
                    href={pageHref(page - 1)}
                    aria-disabled={page <= 1}
                    tabIndex={page <= 1 ? -1 : undefined}
                  >
                    {t.common.previous}
                  </Link>
                </Button>
                <span className="text-sm text-muted-foreground">
                  {t.pages.pageOf(result.page, totalPages)}
                </span>
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  aria-disabled={page >= totalPages}
                  className={page >= totalPages ? 'pointer-events-none opacity-50' : ''}
                >
                  <Link
                    href={pageHref(page + 1)}
                    aria-disabled={page >= totalPages}
                    tabIndex={page >= totalPages ? -1 : undefined}
                  >
                    {t.common.next}
                  </Link>
                </Button>
              </nav>
            )}
          </>
        )}
      </div>
    </div>
  );
}
