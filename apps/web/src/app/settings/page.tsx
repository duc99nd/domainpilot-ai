import type { Metadata } from 'next';
import { PageHeader } from '@/components/pages/page-header';
import { SettingsView } from '@/components/pages/settings-view';
import { getDictionary } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.settings.title };
}

export default async function SettingsPage() {
  const { t } = await getDictionary();
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16">
      <PageHeader title={t.settings.title} />
      <SettingsView />
    </div>
  );
}
