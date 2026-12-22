'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Order, ReturnSummary } from '@careguide/shared';
import { ReturnCard } from '@/components/cards/return-card';
import { OrderCard } from '@/components/cards/store-cards';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n/client';

export function OrdersList() {
  const { t } = useI18n();
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<ReturnSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setOrders(await api<Order[]>('/store/orders'));
    } catch (err) {
      setError(errorMessage(err, t.errors));
      setOrders((current) => current ?? []);
    }
  }, [t.errors]);
  useEffect(() => void load(), [load]);

  async function prepare(reference: string, productId: string) {
    setBusy(true);
    setError(null);
    try {
      setPrepared(
        await api<ReturnSummary>('/store/returns/prepare', {
          method: 'POST',
          body: JSON.stringify({ reference, productId }),
        }),
      );
    } catch (err) {
      setError(errorMessage(err, t.errors));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4" data-testid="orders-list" aria-live="polite" aria-busy={!orders}>
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-4 text-sm text-destructive"
        >
          {error}
          <Button size="sm" variant="outline" onClick={() => void load()}>
            {t.common.retry}
          </Button>
        </div>
      )}
      {orders === null ? (
        <>
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </>
      ) : (
        orders.map((order) => (
          <div key={order.reference} className="grid gap-3">
            <OrderCard
              order={order}
              disabled={busy}
              onReturn={(item) => void prepare(order.reference, item.productId)}
            />
            {prepared?.orderReference === order.reference && (
              <ReturnCard key={prepared.token} summary={prepared} onDone={() => void load()} />
            )}
          </div>
        ))
      )}
    </div>
  );
}
