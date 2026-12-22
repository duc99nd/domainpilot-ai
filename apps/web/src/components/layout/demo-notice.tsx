'use client';

import { TriangleAlert } from 'lucide-react';
import { useDomain } from '@/lib/domain-client';
import { useI18n } from '@/lib/i18n/client';

export function DemoNotice() {
  const { t } = useI18n();
  const domain = useDomain();
  return (
    <div
      role="note"
      data-testid="demo-notice"
      className="border-b border-warning-foreground/15 bg-warning text-warning-foreground"
    >
      <p className="mx-auto flex max-w-7xl items-start gap-2 px-4 py-2 text-xs leading-5 sm:items-center sm:text-sm">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 sm:mt-0" aria-hidden />
        <span>{t.domains[domain].banner}</span>
      </p>
    </div>
  );
}
