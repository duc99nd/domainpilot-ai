import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AssistantWorkspace } from '@/components/assistant/assistant-workspace';
import { getDictionary } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDictionary();
  return { title: t.assistant.title };
}

export default function AssistantPage() {
  return (
    <Suspense>
      <AssistantWorkspace />
    </Suspense>
  );
}
