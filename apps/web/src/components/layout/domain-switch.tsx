'use client';

import { usePathname, useRouter } from 'next/navigation';
import { DOMAIN_IDS, type DomainId } from '@careguide/shared';
import { assistantHref } from '@/lib/domain';
import { useDomain } from '@/lib/domain-client';
import { useI18n } from '@/lib/i18n/client';
import { cn } from '@/lib/utils';
import { DOMAIN_ICONS } from './domain-icons';

/** Pages that exist in both domains stay open; everything else leads to a clean chat. */
const SHARED_PAGES = ['/sources', '/settings'];

export function DomainSwitch({ className }: { className?: string }) {
  const { t } = useI18n();
  const current = useDomain();
  const router = useRouter();
  const pathname = usePathname();
  const choose = (domain: DomainId) => {
    if (domain === current) return;
    router.push(
      SHARED_PAGES.includes(pathname) ? `${pathname}?domain=${domain}` : assistantHref(domain),
    );
  };
  return (
    <div
      role="group"
      aria-label={t.nav.chooseDomain}
      className={cn('flex rounded-lg border bg-muted/40 p-0.5', className)}
    >
      {DOMAIN_IDS.map((domain) => {
        const Icon = DOMAIN_ICONS[domain];
        return (
          <button
            key={domain}
            type="button"
            onClick={() => choose(domain)}
            aria-pressed={domain === current}
            data-testid={`domain-${domain}`}
            className={cn(
              'flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground',
              domain === current && 'bg-background text-foreground shadow-sm ring-1 ring-border',
            )}
          >
            <Icon className={cn('size-4', domain === current && 'text-primary')} aria-hidden />
            {t.domains[domain].name}
          </button>
        );
      })}
    </div>
  );
}
