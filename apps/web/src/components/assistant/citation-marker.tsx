'use client';

import { useI18n } from '@/lib/i18n/client';

/** Points to a numbered source. Scrolls the message list only, then focuses the source link. */
export function CitationMarker({ targetId, index }: { targetId: string; index: number }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={() => {
        const target = document.getElementById(targetId);
        const list = target?.closest('[data-message-list]');
        if (!target || !list) return;
        const offset = target.getBoundingClientRect().top - list.getBoundingClientRect().top;
        list.scrollTo({ top: list.scrollTop + offset - list.clientHeight / 3 });
        target.querySelector('a')?.focus({ preventScroll: true });
      }}
      className="mx-0.5 inline-flex size-4 -translate-y-1 items-center justify-center rounded bg-primary/10 align-baseline text-[10px] font-semibold text-primary hover:bg-primary/20"
      aria-label={t.cards.goToSource(index)}
      data-testid="citation-marker"
    >
      {index}
    </button>
  );
}
