'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ConfirmationSummary, SlotView } from '@careguide/shared';
import { ConfirmationCard } from '@/components/cards/confirmation-card';
import { SlotPicker } from '@/components/cards/slot-picker';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n/client';

interface SlotsResponse {
  providerId: string;
  slots: SlotView[];
  dates: string[];
}

/** Loads a doctor's availability and turns a picked slot into a confirmation card. */
export function BookingPanel({ slug }: { slug: string }) {
  const { t } = useI18n();
  const [data, setData] = useState<{ slots: SlotView[]; dates: string[] } | null>(null);
  const [summary, setSummary] = useState<ConfirmationSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(
    async (date?: string) => {
      setError(null);
      try {
        const query = date ? `?date=${encodeURIComponent(date)}` : '';
        const result = await api<SlotsResponse>(
          `/providers/${encodeURIComponent(slug)}/slots${query}`,
        );
        setData((previous) =>
          date && previous
            ? {
                dates: previous.dates,
                slots: [...previous.slots.filter((s) => s.localDate !== date), ...result.slots],
              }
            : { dates: result.dates, slots: result.slots },
        );
      } catch (err) {
        setError(errorMessage(err, t.errors));
      } finally {
        setLoading(false);
      }
    },
    [slug, t.errors],
  );

  useEffect(() => {
    void load();
  }, [load]);

  async function select(slot: SlotView) {
    setBusy(true);
    setError(null);
    setSummary(null);
    try {
      setSummary(
        await api<ConfirmationSummary>('/appointments/prepare', {
          method: 'POST',
          body: JSON.stringify({ slotId: slot.id }),
        }),
      );
    } catch (err) {
      setError(errorMessage(err, t.errors));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="booking-title"
      data-testid="booking-panel"
      className="grid min-w-0 gap-4 rounded-lg border bg-card p-4"
    >
      <h2 id="booking-title" className="text-lg font-semibold">
        {t.provider.book} · {t.pages.bookingTitle}
      </h2>
      {loading ? (
        <div className="grid gap-2" aria-busy="true">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : data ? (
        <SlotPicker
          slots={data.slots}
          dates={data.dates}
          onPickDate={(date) => void load(date)}
          onSelect={(slot) => void select(slot)}
          disabled={busy}
          selectedSlotId={summary?.slot.id ?? null}
        />
      ) : null}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          {error}
          {!data && (
            <Button size="sm" variant="outline" onClick={() => void load()}>
              {t.common.retry}
            </Button>
          )}
        </div>
      )}
      {summary && <ConfirmationCard key={summary.slot.id} summary={summary} />}
    </section>
  );
}
