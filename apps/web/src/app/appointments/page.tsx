import type { Metadata } from 'next';
import { AppointmentsList } from '@/components/pages/appointments-list';
import { PageHeader } from '@/components/pages/page-header';
import { getDictionary } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.appointments.title };
}

export default async function AppointmentsPage() {
  const { t } = await getDictionary();
  return (
    <div className="mx-auto w-full max-w-4xl px-4 pb-16">
      <PageHeader title={t.appointments.title} subtitle={t.appointments.subtitle} />
      <AppointmentsList />
    </div>
  );
}
