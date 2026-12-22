'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Clock, MapPin } from 'lucide-react';
import type { ClinicSummary, ProviderDetails } from '@careguide/shared';
import { AppointmentItem } from '@/components/cards/appointment-item';
import { ProviderAvatar } from '@/components/cards/provider-avatar';
import { ProviderCard } from '@/components/cards/provider-card';
import { SlotPicker } from '@/components/cards/slot-picker';
import { Button } from '@/components/ui/button';
import type { CareDataTypes, ChatActions } from '@/lib/chat-types';
import { formatSlot, formatVnd } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';

export function ProvidersCard({
  data,
  actions,
}: {
  data: CareDataTypes['providers'];
  actions: ChatActions;
}) {
  const { t, locale } = useI18n();
  const [selected, setSelected] = useState<string[]>([]);
  const toggle = (id: string) =>
    setSelected((s) =>
      s.includes(id) ? s.filter((x) => x !== id) : s.length >= 4 ? s : [...s, id],
    );
  if (data.items.length === 0) return null;
  return (
    <section data-testid="providers-card" className="grid grid-cols-1 gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-muted-foreground">
          {t.cards.providersFound(data.total)}
        </h3>
        {selected.length >= 2 && (
          <Button
            size="sm"
            variant="secondary"
            disabled={actions.disabled}
            onClick={() =>
              actions.sendAction?.(
                { type: 'compare', providerIds: selected },
                t.cards.compareSelected(selected.length),
              )
            }
            data-testid="compare-button"
          >
            {t.cards.compareSelected(selected.length)}
          </Button>
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {data.items.map((p, i) => (
          <ProviderCard
            key={p.id}
            provider={p}
            index={i + 1}
            disabled={actions.disabled}
            selected={selected.includes(p.id)}
            onToggleSelect={() => toggle(p.id)}
            onShowSlots={() =>
              actions.sendAction?.(
                { type: 'show_slots', providerId: p.id },
                `${t.cards.showSlots}: ${p.title} ${p.fullName}`,
              )
            }
            onSelectSlot={(slot) =>
              actions.sendAction?.(
                { type: 'select_slot', slotId: slot.id },
                `${p.title} ${p.fullName} · ${formatSlot(slot.localDate, slot.localTime, locale)}`,
              )
            }
          />
        ))}
      </div>
    </section>
  );
}

export function SlotsCard({
  data,
  actions,
}: {
  data: CareDataTypes['slots'];
  actions: ChatActions;
}) {
  const { t, locale } = useI18n();
  const p = data.provider;
  return (
    <section data-testid="slots-card" className="rounded-lg border bg-card p-4">
      <div className="mb-3 flex items-center gap-3">
        <ProviderAvatar name={p.fullName} hue={p.avatarHue} className="size-9 text-xs" />
        <div>
          <h3 className="font-semibold leading-tight">
            {t.cards.slotsFor}: {p.title} {p.fullName}
          </h3>
          <p className="text-xs text-muted-foreground">{p.clinic.name}</p>
        </div>
      </div>
      <SlotPicker
        slots={data.slots}
        dates={data.dates}
        disabled={actions.disabled}
        onPickDate={(date) =>
          actions.sendAction?.(
            { type: 'show_slots', providerId: p.id, date },
            `${t.cards.showSlots}: ${p.fullName} · ${date}`,
          )
        }
        onSelect={(slot) =>
          actions.sendAction?.(
            { type: 'select_slot', slotId: slot.id },
            `${p.title} ${p.fullName} · ${formatSlot(slot.localDate, slot.localTime, locale)}`,
          )
        }
      />
    </section>
  );
}

export function ProviderBrief({ data, actions }: { data: ProviderDetails; actions: ChatActions }) {
  const { t, locale } = useI18n();
  return (
    <section data-testid="provider-brief" className="rounded-lg border bg-card p-4">
      <div className="flex items-start gap-3">
        <ProviderAvatar name={data.fullName} hue={data.avatarHue} />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">
            {data.title} {data.fullName}
          </h3>
          <p className="text-sm text-muted-foreground">
            {locale === 'vi' ? data.specialty.nameVi : data.specialty.nameEn} · {data.clinic.name} ·{' '}
            {formatVnd(data.consultationFeeVnd, locale)}
          </p>
          <p className="mt-2 line-clamp-3 text-sm">{locale === 'vi' ? data.bioVi : data.bioEn}</p>
        </div>
      </div>
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          disabled={actions.disabled}
          onClick={() =>
            actions.sendAction?.(
              { type: 'show_slots', providerId: data.id },
              `${t.cards.showSlots}: ${data.fullName}`,
            )
          }
        >
          {t.cards.showSlots}
        </Button>
        <Button size="sm" variant="ghost" asChild>
          <Link href={`/providers/${data.slug}`}>{t.cards.details}</Link>
        </Button>
      </div>
    </section>
  );
}

const WEEKDAYS: Record<string, { vi: string; en: string }> = {
  '1': { vi: 'T2', en: 'Mon' },
  '2': { vi: 'T3', en: 'Tue' },
  '3': { vi: 'T4', en: 'Wed' },
  '4': { vi: 'T5', en: 'Thu' },
  '5': { vi: 'T6', en: 'Fri' },
  '6': { vi: 'T7', en: 'Sat' },
  '7': { vi: 'CN', en: 'Sun' },
};

export function OpeningHours({ hours }: { hours: ClinicSummary['openingHours'] }) {
  const { locale } = useI18n();
  return (
    <ul className="grid grid-cols-[auto_1fr] gap-x-3 text-xs">
      {Object.entries(hours).map(([day, range]) => (
        <li key={day} className="contents">
          <span className="text-muted-foreground">{WEEKDAYS[day]?.[locale] ?? day}</span>
          <span>{range ? `${range[0]}–${range[1]}` : '—'}</span>
        </li>
      ))}
    </ul>
  );
}

export function ClinicsCard({ data }: { data: CareDataTypes['clinics'] }) {
  const { t } = useI18n();
  return (
    <section data-testid="clinics-card" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {data.items.map((c) => (
        <article key={c.id} className="rounded-lg border bg-card p-4">
          <h3 className="font-semibold">{c.name}</h3>
          <p className="mb-2 flex items-center gap-1 text-sm text-muted-foreground">
            <MapPin className="size-3.5" aria-hidden />
            {c.address}
          </p>
          <p className="mb-1 flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <Clock className="size-3.5" aria-hidden />
            {t.cards.openingHours}
          </p>
          <OpeningHours hours={c.openingHours} />
        </article>
      ))}
    </section>
  );
}

export function AppointmentsCard({
  data,
  actions,
}: {
  data: CareDataTypes['appointments'];
  actions: ChatActions;
}) {
  const { t } = useI18n();
  if (data.items.length === 0) {
    return (
      <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
        {t.cards.noAppointments}
      </p>
    );
  }
  return (
    <section data-testid="appointments-card" className="grid grid-cols-1 gap-3">
      {data.items.map((a) => (
        <AppointmentItem key={a.id} appointment={a} conversationId={actions.conversationId} />
      ))}
    </section>
  );
}
