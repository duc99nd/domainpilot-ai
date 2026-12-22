import type { Metadata } from 'next';
import { OrdersList } from '@/components/pages/orders-list';
import { PageHeader } from '@/components/pages/page-header';
import { getDictionary } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.store.orders };
}

export default async function OrdersPage() {
  const { t } = await getDictionary();
  return (
    <div className="mx-auto w-full max-w-4xl px-4 pb-16">
      <PageHeader title={t.store.orders} subtitle={t.store.ordersSubtitle} />
      <OrdersList />
    </div>
  );
}
