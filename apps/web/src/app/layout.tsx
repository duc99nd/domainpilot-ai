import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { DemoNotice } from '@/components/layout/demo-notice';
import { SiteHeader } from '@/components/layout/site-header';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AiProvider } from '@/lib/ai-client';
import { DomainProvider } from '@/lib/domain-client';
import { rememberedDomain } from '@/lib/domain-server';
import { I18nProvider } from '@/lib/i18n/client';
import { getDictionary } from '@/lib/i18n/server';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return {
    title: { default: t.meta.title, template: `%s · DomainPilot AI` },
    description: t.meta.description,
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = { themeColor: '#0f766e', width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { locale, t } = await getDictionary();
  return (
    <html lang={locale}>
      <body className="flex min-h-dvh flex-col">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
        >
          {t.nav.skip}
        </a>
        <I18nProvider locale={locale}>
          <DomainProvider remembered={await rememberedDomain()}>
            <AiProvider>
              <TooltipProvider>
                <SiteHeader />
                <DemoNotice />
                <main id="main" className="flex flex-1 flex-col">
                  {children}
                </main>
                <footer className="border-t text-xs text-muted-foreground">
                  <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-4">
                    <span>{t.footer.note}</span>
                    {process.env['PUBLIC_MODE'] !== 'true' && (
                      <Link
                        href="/api/docs"
                        className="underline-offset-4 hover:underline"
                        prefetch={false}
                      >
                        {t.footer.api}
                      </Link>
                    )}
                  </div>
                </footer>
              </TooltipProvider>
            </AiProvider>
          </DomainProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
