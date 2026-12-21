import Link from 'next/link';
import {
  ArrowRight,
  CalendarCheck2,
  Database,
  FileSearch,
  SlidersHorizontal,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getDictionary } from '@/lib/i18n/server';
import { serverApi } from '@/lib/api';

const ICONS = [SlidersHorizontal, Database, CalendarCheck2, FileSearch];

async function loadStats() {
  try {
    const [ready, clinics, meta, docs] = await Promise.all([
      serverApi<{ counts: { providers: number } }>('/ready'),
      serverApi<unknown[]>('/clinics'),
      serverApi<{ specialties: unknown[] }>('/meta'),
      serverApi<unknown[]>('/knowledge/documents'),
    ]);
    return {
      clinics: clinics.length,
      providers: ready.counts.providers,
      specialties: meta.specialties.length,
      documents: docs.length,
    };
  } catch {
    return null;
  }
}

export default async function HomePage() {
  const { t } = await getDictionary();
  const stats = await loadStats();
  return (
    <div className="mx-auto w-full max-w-6xl px-4">
      <section className="grid gap-6 py-14 md:py-20">
        <p className="text-sm font-medium text-primary">{t.home.eyebrow}</p>
        <h1 className="max-w-3xl text-balance text-4xl font-semibold tracking-tight md:text-5xl">
          {t.home.title}
        </h1>
        <p className="max-w-2xl text-pretty text-lg text-muted-foreground">{t.home.subtitle}</p>
        <div className="flex flex-wrap gap-3">
          <Button asChild size="lg">
            <Link href="/assistant" data-testid="cta-assistant">
              {t.home.ctaAssistant}
              <ArrowRight aria-hidden />
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link href="/providers">{t.home.ctaDirectory}</Link>
          </Button>
        </div>
        {stats && (
          <dl className="mt-4 flex flex-wrap gap-x-10 gap-y-3" data-testid="home-stats">
            {(['clinics', 'providers', 'specialties', 'documents'] as const).map((key) =>
              stats[key] !== undefined ? (
                <div key={key}>
                  <dt className="sr-only">{t.home.stats[key]}</dt>
                  <dd>
                    <span className="text-2xl font-semibold">{stats[key]}</span>{' '}
                    <span className="text-sm text-muted-foreground">{t.home.stats[key]}</span>
                  </dd>
                </div>
              ) : null,
            )}
          </dl>
        )}
      </section>
      <section className="grid gap-6 pb-12" aria-labelledby="features">
        <h2 id="features" className="text-2xl font-semibold">
          {t.home.featuresTitle}
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {t.home.features.map((f, i) => {
            const Icon = ICONS[i] ?? Database;
            return (
              <article key={f.title} className="rounded-xl border bg-card p-5">
                <Icon className="mb-3 size-6 text-primary" aria-hidden />
                <h3 className="font-semibold">{f.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{f.body}</p>
              </article>
            );
          })}
        </div>
      </section>
      <section className="mb-16 rounded-xl border bg-secondary/50 p-6" aria-labelledby="limits">
        <h2 id="limits" className="flex items-center gap-2 text-lg font-semibold">
          <ShieldCheck className="size-5 text-primary" aria-hidden />
          {t.home.limitsTitle}
        </h2>
        <ul className="mt-3 grid gap-2 text-sm text-muted-foreground">
          {t.home.limits.map((l) => (
            <li key={l} className="flex gap-2">
              <span aria-hidden>•</span>
              {l}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
