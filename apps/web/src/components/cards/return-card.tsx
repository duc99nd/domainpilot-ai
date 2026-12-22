'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { CircleCheck, Clock, FileText, PackageOpen, ShieldCheck } from 'lucide-react';
import type { ReturnResult, ReturnSummary } from '@careguide/shared';
import { Button } from '@/components/ui/button';
import { api, dismissConfirmation, errorMessage } from '@/lib/api';
import { sourceHref } from '@/lib/domain';
import { formatDateTime, formatLocalDate, formatVnd } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';

/**
 * Review step of a simulated return. The request exists only after the user states that
 * the item is unopened and presses Confirm, which posts the single-use token.
 */
export function ReturnCard({
  summary,
  onDone,
}: {
  summary: ReturnSummary;
  onDone?: (result: ReturnResult) => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const [unopened, setUnopened] = useState(false);
  const [state, setState] = useState<'idle' | 'submitting' | 'dismissed'>('idle');
  const [result, setResult] = useState<ReturnResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const historical = !summary.token;
  const expired = !historical && new Date(summary.expiresAt).getTime() < Date.now();

  async function submit(work: () => Promise<void>) {
    setState('submitting');
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorMessage(err, t.errors));
    } finally {
      setState((s) => (s === 'submitting' ? 'idle' : s));
    }
  }
  const confirm = () =>
    submit(async () => {
      const response = await api<ReturnResult>('/store/confirmations', {
        method: 'POST',
        body: JSON.stringify({ token: summary.token, unopened }),
      });
      setResult(response);
      onDone?.(response);
    });
  const dismiss = () =>
    submit(async () => {
      await dismissConfirmation('/store/confirmations/cancel', summary.token);
      setState('dismissed');
    });

  if (result) return <ReturnResultCard result={result} />;

  return (
    <section
      data-testid="return-card"
      aria-labelledby={`${id}-title`}
      className="rounded-lg border-2 border-primary/30 bg-card p-4"
    >
      <h3 id={`${id}-title`} className="flex items-center gap-2 font-semibold">
        <PackageOpen className="size-5 text-primary" aria-hidden />
        {t.returns.title}
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">{t.returns.intro}</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">{t.returns.item}</dt>
        <dd className="font-medium">
          {summary.item.quantity} × {summary.item.productName} ·{' '}
          {formatVnd(summary.item.unitPriceVnd, locale)}
        </dd>
        <dt className="text-muted-foreground">{t.returns.order}</dt>
        <dd className="font-mono">{summary.orderReference}</dd>
        <dt className="text-muted-foreground">{t.returns.reason}</dt>
        <dd>
          {t.returns.withinWindow(summary.windowDays, formatLocalDate(summary.returnBy, locale))}{' '}
          <Link
            href={sourceHref('store', summary.policyDocuments[locale] ?? undefined)}
            className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
          >
            <FileText className="size-3.5" aria-hidden />
            {t.returns.policy}
          </Link>
        </dd>
      </dl>

      {historical || expired ? (
        <p
          className="mt-3 flex items-center gap-2 rounded-md bg-muted p-2 text-sm text-muted-foreground"
          data-testid="confirmation-inactive"
        >
          <Clock className="size-4 shrink-0" aria-hidden />
          {historical ? t.returns.historical : t.returns.expired}
        </p>
      ) : state === 'dismissed' ? (
        <p className="mt-3 text-sm text-muted-foreground" role="status">
          {t.returns.dismissed}
        </p>
      ) : (
        <form
          className="mt-4 grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (unopened) void confirm();
          }}
        >
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-[var(--primary)]"
              checked={unopened}
              onChange={(e) => setUnopened(e.target.checked)}
              data-testid="unopened"
            />
            {t.returns.unopened}
          </label>
          {error && (
            <p role="alert" className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              disabled={!unopened || state === 'submitting'}
              data-testid="confirm-return"
            >
              <ShieldCheck aria-hidden />
              {t.returns.confirm}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={state === 'submitting'}
              onClick={() => void dismiss()}
              data-testid="dismiss-return"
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

/** Outcome of a confirmed return, shown live and when the conversation is reloaded. */
export function ReturnResultCard({ result }: { result: ReturnResult }) {
  const { t } = useI18n();
  const { request, replayed } = result;
  return (
    <section
      data-testid="return-result"
      className="rounded-lg border border-success/40 bg-success/5 p-4"
    >
      <p className="flex items-center gap-2 font-semibold text-success">
        <CircleCheck className="size-5" aria-hidden />
        {t.returns.done}
      </p>
      <p className="mt-1 text-sm">
        {t.returns.reference}: <strong data-testid="reference-code">{request.reference}</strong> ·{' '}
        {request.productName} · {request.orderReference}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {replayed ? t.confirm.replayed : t.returns.noRefund}
      </p>
      <Button asChild size="sm" variant="outline" className="mt-3">
        <Link href="/store/orders">{t.nav.orders}</Link>
      </Button>
    </section>
  );
}
