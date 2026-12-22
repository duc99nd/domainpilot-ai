import type { Metadata } from 'next';
import Link from 'next/link';
import { PRODUCT_CATEGORIES, type ProductList } from '@careguide/shared';
import { ProductCard } from '@/components/cards/store-cards';
import { PageHeader } from '@/components/pages/page-header';
import { Button } from '@/components/ui/button';
import { serverApi } from '@/lib/server-api';
import { getDictionary } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.store.products };
}

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { t } = await getDictionary();
  const requested = (await searchParams)['category'];
  const category = PRODUCT_CATEGORIES.find((c) => c === requested);
  const result = await serverApi<ProductList>(
    `/store/products${category ? `?category=${category}` : ''}`,
  ).catch(() => null);
  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-16">
      <PageHeader title={t.store.products} subtitle={t.store.productsSubtitle} />
      <nav aria-label={t.store.category} className="mb-4 flex flex-wrap gap-2">
        {[undefined, ...PRODUCT_CATEGORIES].map((c) => (
          <Button
            key={c ?? 'all'}
            asChild
            size="sm"
            variant={c === category ? 'secondary' : 'outline'}
          >
            <Link
              href={c ? `/store/products?category=${c}` : '/store/products'}
              aria-current={c === category ? 'page' : undefined}
            >
              {c ? t.store.categories[c] : t.store.allCategories}
            </Link>
          </Button>
        ))}
      </nav>
      {result ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="product-list">
          {result.items.map((p) => (
            <ProductCard key={p.id} product={p} />
          ))}
        </div>
      ) : (
        <p role="alert" className="rounded-lg border bg-card p-4 text-sm text-destructive">
          {t.errors.generic}
        </p>
      )}
    </div>
  );
}
