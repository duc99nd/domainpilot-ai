'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Compass, Menu } from 'lucide-react';
import type { DomainId } from '@careguide/shared';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { assistantHref, sourceHref } from '@/lib/domain';
import { useDomain } from '@/lib/domain-client';
import { useI18n } from '@/lib/i18n/client';
import type { Dictionary } from '@/lib/i18n/dictionaries';
import { cn } from '@/lib/utils';
import { DomainSwitch } from './domain-switch';
import { LanguageSwitch } from './language-switch';

interface NavLink {
  href: string;
  key: keyof Dictionary['nav'];
}

const OWN_PAGES: Record<DomainId, NavLink[]> = {
  healthcare: [
    { href: '/providers', key: 'providers' },
    { href: '/appointments', key: 'appointments' },
  ],
  store: [
    { href: '/store/products', key: 'products' },
    { href: '/store/orders', key: 'orders' },
  ],
};

const linksOf = (domain: DomainId): NavLink[] => [
  { href: assistantHref(domain), key: 'assistant' },
  ...OWN_PAGES[domain],
  { href: sourceHref(domain), key: 'sources' },
  { href: '/evaluations', key: 'evaluations' },
  { href: '/settings', key: 'settings' },
];

export function SiteHeader() {
  const { t } = useI18n();
  const domain = useDomain();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const isActive = (href: string) => {
    const path = href.split('?')[0]!;
    return pathname === path || pathname.startsWith(`${path}/`);
  };
  const links = linksOf(domain);

  return (
    <header className="sticky top-0 z-40 border-b bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/75">
      <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4">
        <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
          <Compass className="size-5 text-primary" aria-hidden />
          <span className="whitespace-nowrap">DomainPilot AI</span>
        </Link>
        <DomainSwitch className="hidden md:flex" />
        <nav aria-label={t.nav.main} className="hidden flex-1 items-center gap-0.5 lg:flex">
          {links.map((link) => (
            <Link
              key={link.key}
              href={link.href}
              aria-current={isActive(link.href) ? 'page' : undefined}
              className={cn(
                'whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                isActive(link.href) && 'bg-secondary font-medium text-secondary-foreground',
              )}
            >
              {t.nav[link.key]}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <LanguageSwitch />
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label={t.nav.menu}>
                <Menu />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-72">
              <SheetHeader>
                <SheetTitle>DomainPilot AI</SheetTitle>
              </SheetHeader>
              <nav aria-label={t.nav.main} className="flex flex-col gap-1 px-4">
                {links.map((link) => (
                  <Link
                    key={link.key}
                    href={link.href}
                    onClick={() => setMenuOpen(false)}
                    aria-current={isActive(link.href) ? 'page' : undefined}
                    className={cn(
                      'rounded-md px-3 py-2 text-sm hover:bg-muted',
                      isActive(link.href) && 'bg-secondary font-medium',
                    )}
                  >
                    {t.nav[link.key]}
                  </Link>
                ))}
              </nav>
            </SheetContent>
          </Sheet>
        </div>
      </div>
      <div className="px-4 pb-2 md:hidden">
        <DomainSwitch />
      </div>
    </header>
  );
}
