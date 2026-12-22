'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CalendarCheck2, CircleCheck, Clock, ShieldCheck } from 'lucide-react';
import type { ConfirmActionResult, ConfirmationSummary } from '@careguide/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, dismissConfirmation, errorMessage } from '@/lib/api';
import { formatDateTime, formatSlot, formatVnd } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';

interface Props {
  summary: ConfirmationSummary;
  onDone?: (result: ConfirmActionResult) => void;
}

/**
 * The only place a booking, cancellation or reschedule can happen: the user
 * reviews a server-built summary and presses Confirm, which posts the
 * single-use token to /api/confirmations. The language model is never involved.
 */
export function ConfirmationCard({ summary, onDone }: Props) {
  const { t, locale } = useI18n();
  const [patientName, setPatientName] = useState(summary.patientName ?? '');
  const [state, setState] = useState<'idle' | 'submitting' | 'dismissed'>('idle');
  const [result, setResult] = useState<ConfirmActionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const kind = summary.kind;
  const historical = !summary.token;
  const expired = !historical && new Date(summary.expiresAt).getTime() < Date.now();
  const nameValid = kind !== 'BOOK' || patientName.trim().length >= 2;

  async function confirm() {
    setState('submitting');
    setError(null);
    try {
      const response = await api<ConfirmActionResult>('/confirmations', {
        method: 'POST',
        body: JSON.stringify({
          token: summary.token,
          ...(kind === 'BOOK' ? { patientName: patientName.trim() } : {}),
        }),
      });
      setResult(response);
      onDone?.(response);
    } catch (err) {
      setError(errorMessage(err, t.errors));
    } finally {
      setState((s) => (s === 'submitting' ? 'idle' : s));
    }
  }

  async function dismiss() {
    setState('submitting');
    setError(null);
    try {
      await dismissConfirmation('/confirmations/cancel', summary.token);
      setState('dismissed');
    } catch (err) {
      setError(errorMessage(err, t.errors));
      setState('idle');
    }
  }

  if (result) return <ConfirmationResult result={result} />;

  return (
    <section
      data-testid="confirmation-card"
      aria-labelledby={`confirm-${summary.slot.id}`}
      className="rounded-lg border-2 border-primary/30 bg-card p-4"
    >
      <h3 id={`confirm-${summary.slot.id}`} className="flex items-center gap-2 font-semibold">
        <CalendarCheck2 className="size-5 text-primary" aria-hidden />
        {t.confirm[kind]}
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">{t.confirm.intro}</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">{t.confirm.provider}</dt>
        <dd className="font-medium">
          {summary.provider.title} {summary.provider.fullName} ·{' '}
          {locale === 'vi' ? summary.specialty.nameVi : summary.specialty.nameEn}
        </dd>
        {summary.previousSlot && (
          <>
            <dt className="text-muted-foreground">{t.confirm.previous}</dt>
            <dd className="line-through">
              {formatSlot(summary.previousSlot.localDate, summary.previousSlot.localTime, locale)}
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">{t.confirm.when}</dt>
        <dd className="font-medium">
          {formatSlot(summary.slot.localDate, summary.slot.localTime, locale)}
          {summary.slot.consultationType === 'VIDEO' && ` · ${t.common.video}`}
        </dd>
        <dt className="text-muted-foreground">{t.confirm.clinic}</dt>
        <dd>
          {summary.clinic.name}, {summary.clinic.address}
        </dd>
        <dt className="text-muted-foreground">{t.confirm.fee}</dt>
        <dd>{formatVnd(summary.consultationFeeVnd, locale)}</dd>
        {summary.referenceCode && (
          <>
            <dt className="text-muted-foreground">{t.confirm.reference}</dt>
            <dd>{summary.referenceCode}</dd>
          </>
        )}
      </dl>

      {historical || expired ? (
        <p
          className="mt-3 flex items-center gap-2 rounded-md bg-muted p-2 text-sm text-muted-foreground"
          data-testid="confirmation-inactive"
        >
          <Clock className="size-4" aria-hidden />
          {historical ? t.confirm.historical : t.confirm.expired}
        </p>
      ) : state === 'dismissed' ? (
        <p className="mt-3 text-sm text-muted-foreground">{t.confirm.dismissed}</p>
      ) : (
        <form
          className="mt-4 grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (nameValid) void confirm();
          }}
        >
          {kind === 'BOOK' && (
            <div className="grid gap-1.5">
              <Label htmlFor={`patient-${summary.slot.id}`}>{t.confirm.patientName}</Label>
              <Input
                id={`patient-${summary.slot.id}`}
                name="patientName"
                value={patientName}
                maxLength={80}
                autoComplete="off"
                onChange={(e) => setPatientName(e.target.value)}
                placeholder={t.confirm.patientNameExample}
                aria-describedby={`patient-hint-${summary.slot.id}`}
                data-testid="patient-name"
              />
              <p id={`patient-hint-${summary.slot.id}`} className="text-xs text-muted-foreground">
                {t.confirm.patientNameHint}
              </p>
            </div>
          )}
          {error && (
            <p role="alert" className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              disabled={!nameValid || state === 'submitting'}
              variant={kind === 'CANCEL' ? 'destructive' : 'default'}
              data-testid="confirm-button"
            >
              <ShieldCheck aria-hidden />
              {t.confirm.confirmButton[kind]}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={state === 'submitting'}
              onClick={() => void dismiss()}
            >
              {t.confirm.dismiss}
            </Button>
            <span className="ml-auto text-xs text-muted-foreground">
              {t.confirm.expiresIn} {formatDateTime(summary.expiresAt, locale)}
            </span>
          </div>
        </form>
      )}
    </section>
  );
}

/** Outcome of a confirmed action, shown live and when the conversation is reloaded. */
export function ConfirmationResult({
  result,
  showLink = true,
}: {
  result: ConfirmActionResult;
  showLink?: boolean;
}) {
  const { t, locale } = useI18n();
  return (
    <section
      data-testid="confirmation-result"
      className="rounded-lg border border-success/40 bg-success/5 p-4"
    >
      <p className="flex items-center gap-2 font-semibold text-success">
        <CircleCheck className="size-5" aria-hidden />
        {t.confirm.done[result.kind]}
      </p>
      <p className="mt-1 text-sm">
        {t.confirm.reference}:{' '}
        <strong data-testid="reference-code">{result.appointment.referenceCode}</strong> ·{' '}
        {formatSlot(result.appointment.localDate, result.appointment.localTime, locale)}
      </p>
      {result.replayed && (
        <p className="mt-1 text-xs text-muted-foreground">{t.confirm.replayed}</p>
      )}
      {showLink && (
        <Button asChild size="sm" variant="outline" className="mt-3">
          <Link href="/appointments">{t.nav.appointments}</Link>
        </Button>
      )}
    </section>
  );
}
