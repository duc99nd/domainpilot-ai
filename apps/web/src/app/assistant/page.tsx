import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AssistantWorkspace } from '@/components/assistant/assistant-workspace';
import { pageDomain } from '@/lib/domain-server';
import { getDictionary } from '@/lib/i18n/server';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.domains[await pageDomain('/assistant', searchParams)].assistant.title };
}

export default function AssistantPage() {
  return (
    <Suspense>
      <AssistantWorkspace />
    </Suspense>
  );
}
