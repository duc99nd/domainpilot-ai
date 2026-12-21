'use client';

import { useMemo, useState } from 'react';
import { Video } from 'lucide-react';
import type { SlotView } from '@careguide/shared';
import { Button } from '@/components/ui/button';
import { formatLocalDate } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';
import { cn } from '@/lib/utils';

interface Props {
  slots: SlotView[];
  onSelect: (slot: SlotView) => void;
  disabled?: boolean;
  /** Called when the user picks a date that has no slots loaded yet. */
  dates?: string[];
  onPickDate?: (date: string) => void;
  selectedSlotId?: string | null;
}

/** Date tabs plus time chips. Slots come from the database; nothing here is invented. */
export function SlotPicker({
  slots,
  onSelect,
  disabled,
  dates,
  onPickDate,
  selectedSlotId,
}: Props) {
  const { t, locale } = useI18n();
  const byDate = useMemo(() => {
    const map = new Map<string, SlotView[]>();
    for (const slot of slots) map.set(slot.localDate, [...(map.get(slot.localDate) ?? []), slot]);
    return map;
  }, [slots]);
  const allDates = useMemo(
    () => [...new Set([...(dates ?? []), ...byDate.keys()])].sort(),
    [dates, byDate],
  );
  const [activeDate, setActiveDate] = useState<string | null>(
    allDates.find((d) => byDate.has(d)) ?? allDates[0] ?? null,
  );
  const current = activeDate ? (byDate.get(activeDate) ?? []) : [];

  if (allDates.length === 0)
    return <p className="text-sm text-muted-foreground">{t.cards.noSlots}</p>;

  return (
    <div className="grid min-w-0 gap-3" data-testid="slot-picker">
      <div className="min-w-0">
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t.cards.pickDate}</p>
        <div
          className="flex gap-1.5 overflow-x-auto pb-1"
          role="tablist"
          aria-label={t.cards.pickDate}
        >
          {allDates.map((date) => {
            const count = byDate.get(date)?.length;
            return (
              <button
                key={date}
                type="button"
                role="tab"
                aria-selected={date === activeDate}
                onClick={() => {
                  setActiveDate(date);
                  if (!byDate.has(date)) onPickDate?.(date);
                }}
                className={cn(
                  'shrink-0 rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted',
                  date === activeDate && 'border-primary bg-accent text-accent-foreground',
                )}
              >
                <span className="block font-medium">{formatLocalDate(date, locale)}</span>
                {count !== undefined && <span className="text-muted-foreground">{count}</span>}
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t.cards.pickTime}</p>
        {current.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t.cards.noSlots}</p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(4.75rem,1fr))] gap-1.5">
            {current.map((slot) => (
              <Button
                key={slot.id}
                size="sm"
                variant={selectedSlotId === slot.id ? 'default' : 'outline'}
                disabled={disabled}
                onClick={() => onSelect(slot)}
                data-testid="slot-time"
                className="gap-1"
              >
                {slot.consultationType === 'VIDEO' && (
                  <Video className="size-3" aria-label={t.common.video} />
                )}
                {slot.localTime}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
