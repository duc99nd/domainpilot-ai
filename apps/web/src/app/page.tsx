import Link from 'next/link';
import { ArrowRight, FileSearch, Lock, Languages, ShieldCheck, Split } from 'lucide-react';
import { DOMAIN_IDS, type DomainId } from '@careguide/shared';
import { DOMAIN_ICONS } from '@/components/layout/domain-icons';
import { Button } from '@/components/ui/button';
import { assistantHref } from '@/lib/domain';
import { getDictionary } from '@/lib/i18n/server';

const FEATURE_ICONS = [Split, FileSearch, ShieldCheck, Languages];

const BROWSE: Record<DomainId, string> = {
  healthcare: '/providers',
  store: '/sources?domain=store',
};

export default async function HomePage() {
  const { t } = await getDictionary();
  return (
    <div className="mx-auto w-full max-w-6xl px-4">
      <section className="grid gap-5 pt-12 pb-8 md:pt-16">
        <p className="text-sm font-medium text-primary">{t.home.eyebrow}</p>
        <h1 className="max-w-3xl text-balance text-4xl font-semibold tracking-tight md:text-5xl">
          {t.home.title}
        </h1>
        <p className="max-w-2xl text-pretty text-lg text-muted-foreground">{t.home.subtitle}</p>
      </section>
      <section className="grid gap-4 pb-12 md:grid-cols-2" aria-label={t.home.demosTitle}>
        {DOMAIN_IDS.map((domain) => {
          const Icon = DOMAIN_ICONS[domain];
          const { name, home } = t.domains[domain];
          return (
            <article key={domain} className="flex flex-col rounded-xl border bg-card p-6 shadow-xs">
              <h2 className="flex items-center gap-2 text-xl font-semibold">
                <Icon className="size-5 text-primary" aria-hidden />
                {name}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">{home.example}</p>
              <ul className="mt-4 grid flex-1 content-start gap-2 text-sm">
                {home.abilities.map((item) => (
                  <li key={item} className="flex gap-2">
                    <span aria-hidden className="text-primary">
                      •
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
              <div className="mt-6 flex flex-wrap gap-2">
                <Button asChild>
                  <Link href={assistantHref(domain)} data-testid={`cta-${domain}`}>
                    {home.open}
                    <ArrowRight aria-hidden />
                  </Link>
                </Button>
                <Button asChild variant="outline">
                  <Link href={BROWSE[domain]}>{home.browse}</Link>
                </Button>
              </div>
            </article>
          );
        })}
      </section>
      <section className="grid gap-6 pb-12" aria-labelledby="features">
        <h2 id="features" className="text-2xl font-semibold">
          {t.home.featuresTitle}
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {t.home.features.map((f, i) => {
            const Icon = FEATURE_ICONS[i] ?? Split;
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
          <Lock className="size-5 text-primary" aria-hidden />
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
