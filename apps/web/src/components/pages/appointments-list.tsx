'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { AppointmentView, ConfirmActionResult } from '@careguide/shared';
import { AppointmentItem } from '@/components/cards/appointment-item';
import { ConfirmationResult } from '@/components/cards/confirmation-card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n/client';

type Scope = 'upcoming' | 'past' | 'all';

export function AppointmentsList() {
  const { t } = useI18n();
  const [scope, setScope] = useState<Scope>('upcoming');
  const [items, setItems] = useState<AppointmentView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Kept here, not in the item: a cancelled appointment leaves the
  // "upcoming" list on reload, and its outcome must stay visible.
  const [lastResult, setLastResult] = useState<ConfirmActionResult | null>(null);

  const load = useCallback(
    async (target: Scope) => {
      setError(null);
      try {
        setItems(await api<AppointmentView[]>(`/appointments?scope=${target}`));
      } catch (err) {
        setError(errorMessage(err, t.errors));
        setItems([]);
      }
    },
    [t.errors],
  );

  useEffect(() => {
    void load(scope);
  }, [scope, load]);

  return (
    <div className="grid gap-4">
      <Tabs
        value={scope}
        onValueChange={(v) => {
          setItems(null);
          setScope(v as Scope);
        }}
      >
        <TabsList>
          <TabsTrigger value="upcoming">{t.appointments.upcoming}</TabsTrigger>
          <TabsTrigger value="past">{t.appointments.past}</TabsTrigger>
          <TabsTrigger value="all">{t.appointments.all}</TabsTrigger>
        </TabsList>
      </Tabs>
      {lastResult && (
        <div data-testid="appointments-result">
          <ConfirmationResult result={lastResult} showLink={false} />
        </div>
      )}
      <div data-testid="appointments-list" aria-live="polite" aria-busy={items === null}>
        {items === null ? (
          <div className="grid gap-3">
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-4 text-sm text-destructive"
          >
            {error}
            <Button size="sm" variant="outline" onClick={() => void load(scope)}>
              {t.common.retry}
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div
            className="rounded-lg border bg-card p-8 text-center"
            data-testid="appointments-empty"
          >
            <p className="text-muted-foreground">{t.appointments.empty}</p>
            <Button asChild className="mt-4">
              <Link href="/providers">{t.appointments.findProvider}</Link>
            </Button>
          </div>
        ) : (
          <ul className="grid gap-3">
            {items.map((a) => (
              <li key={a.id}>
                <AppointmentItem
                  appointment={a}
                  onChanged={(result) => {
                    setLastResult(result);
                    void load(scope);
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
