'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CalendarX2, Repeat2 } from 'lucide-react';
import type {
  AppointmentView,
  ConfirmActionResult,
  ConfirmationSummary,
  SlotView,
} from '@careguide/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api, errorMessage } from '@/lib/api';
import { formatSlot, formatVnd } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';
import { ConfirmationCard } from './confirmation-card';
import { SlotPicker } from './slot-picker';

interface Props {
  appointment: AppointmentView;
  conversationId?: string;
  /** Called after a confirmed cancel or reschedule, with its outcome. */
  onChanged?: (result: ConfirmActionResult) => void;
}

/** One appointment with cancel / reschedule flows. Both end in a ConfirmationCard. */
export function AppointmentItem({ appointment, conversationId, onChanged }: Props) {
  const { t, locale } = useI18n();
  const [mode, setMode] = useState<'idle' | 'reschedule'>('idle');
  const [slots, setSlots] = useState<{ slots: SlotView[]; dates: string[] } | null>(null);
  const [summary, setSummary] = useState<ConfirmationSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const upcoming =
    appointment.status === 'CONFIRMED' && new Date(appointment.startsAt).getTime() > Date.now();
  const specialty = locale === 'vi' ? appointment.specialty.nameVi : appointment.specialty.nameEn;

  async function run<T>(work: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    try {
      return await work();
    } catch (err) {
      setError(errorMessage(err, t.errors));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  const prepareCancel = () =>
    run(async () => {
      setMode('idle');
      setSummary(
        await api<ConfirmationSummary>('/appointments/cancel/prepare', {
          method: 'POST',
          body: JSON.stringify({
            appointmentId: appointment.id,
            ...(conversationId ? { conversationId } : {}),
          }),
        }),
      );
    });

  const loadSlots = (date?: string) =>
    run(async () => {
      setSummary(null);
      setMode('reschedule');
      const query = date ? `?date=${date}` : '';
      const result = await api<{ slots: SlotView[]; dates: string[] }>(
        `/providers/${appointment.provider.id}/slots${query}`,
      );
      setSlots((previous) =>
        previous && date
          ? {
              dates: previous.dates,
              slots: [...previous.slots.filter((s) => s.localDate !== date), ...result.slots],
            }
          : result,
      );
    });

  const prepareReschedule = (slot: SlotView) =>
    run(async () => {
      setSummary(
        await api<ConfirmationSummary>('/appointments/reschedule/prepare', {
          method: 'POST',
          body: JSON.stringify({
            appointmentId: appointment.id,
            newSlotId: slot.id,
            ...(conversationId ? { conversationId } : {}),
          }),
        }),
      );
    });

  return (
    <article data-testid="appointment-item" className="rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold">
            {formatSlot(appointment.localDate, appointment.localTime, locale)}
            {appointment.consultationType === 'VIDEO' && ` · ${t.common.video}`}
          </p>
          <p className="text-sm">
            <Link href={`/providers/${appointment.provider.slug}`} className="hover:underline">
              {appointment.provider.title} {appointment.provider.fullName}
            </Link>{' '}
            · {specialty}
          </p>
          <p className="text-sm text-muted-foreground">
            {appointment.clinic.name} — {appointment.clinic.address}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t.confirm.reference}: <span className="font-mono">{appointment.referenceCode}</span> ·{' '}
            {appointment.patientName} · {formatVnd(appointment.consultationFeeVnd, locale)}
          </p>
        </div>
        <Badge variant={appointment.status === 'CONFIRMED' ? 'default' : 'secondary'}>
          {t.appointments.status[appointment.status]}
        </Badge>
      </div>
      {upcoming && !summary && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadSlots()}>
            <Repeat2 aria-hidden />
            {t.appointments.reschedule}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive"
            disabled={busy}
            onClick={() => void prepareCancel()}
          >
            <CalendarX2 aria-hidden />
            {t.appointments.cancel}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-md bg-destructive/10 p-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {mode === 'reschedule' && slots && !summary && (
        <div className="mt-3 rounded-md border p-3">
          <p className="mb-2 text-sm font-medium">{t.appointments.chooseNewSlot}</p>
          <SlotPicker
            slots={slots.slots}
            dates={slots.dates}
            onPickDate={(d) => void loadSlots(d)}
            onSelect={(s) => void prepareReschedule(s)}
            disabled={busy}
          />
        </div>
      )}
      {summary && (
        <div className="mt-3">
          <ConfirmationCard summary={summary} onDone={(result) => onChanged?.(result)} />
        </div>
      )}
    </article>
  );
}
