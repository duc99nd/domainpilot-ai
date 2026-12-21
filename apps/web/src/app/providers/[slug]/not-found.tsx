import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { getDictionary } from '@/lib/i18n/server';

export default async function ProviderNotFound() {
  const { t } = await getDictionary();
  return (
    <div
      className="mx-auto w-full max-w-6xl px-4 py-16 text-center"
      data-testid="provider-not-found"
    >
      <h1 className="text-2xl font-semibold">{t.provider.notFound}</h1>
      <p className="mt-2 text-muted-foreground">{t.pages.providerNotFoundBody}</p>
      <Button asChild className="mt-6">
        <Link href="/providers">{t.pages.backToDirectory}</Link>
      </Button>
    </div>
  );
}
