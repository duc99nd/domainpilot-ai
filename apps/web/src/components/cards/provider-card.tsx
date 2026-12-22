'use client';

import Link from 'next/link';
import { Building2, CalendarClock, Languages, MapPin, Video } from 'lucide-react';
import type { ProviderSummary, SlotView } from '@careguide/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatShortDate, formatVnd } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';
import { cn } from '@/lib/utils';
import { ProviderAvatar } from './provider-avatar';

const LANGUAGE_NAMES: Record<string, { vi: string; en: string }> = {
  vi: { vi: 'Tiếng Việt', en: 'Vietnamese' },
  en: { vi: 'Tiếng Anh', en: 'English' },
  fr: { vi: 'Tiếng Pháp', en: 'French' },
  ja: { vi: 'Tiếng Nhật', en: 'Japanese' },
  ko: { vi: 'Tiếng Hàn', en: 'Korean' },
  zh: { vi: 'Tiếng Trung', en: 'Chinese' },
};

export function languageName(code: string, locale: 'vi' | 'en') {
  return LANGUAGE_NAMES[code]?.[locale] ?? code;
}

interface Props {
  provider: ProviderSummary;
  index?: number;
  onShowSlots?: () => void;
  onSelectSlot?: (slot: SlotView) => void;
  selected?: boolean;
  onToggleSelect?: () => void;
  disabled?: boolean;
}

export function ProviderCard({
  provider,
  index,
  onShowSlots,
  onSelectSlot,
  selected,
  onToggleSelect,
  disabled,
}: Props) {
  const { t, locale } = useI18n();
  const specialty = locale === 'vi' ? provider.specialty.nameVi : provider.specialty.nameEn;
  return (
    <article
      data-testid="provider-card"
      className={cn(
        'flex flex-col gap-3 rounded-lg border bg-card p-4 shadow-xs transition-colors',
        selected && 'border-primary ring-1 ring-primary',
      )}
    >
      <div className="flex items-start gap-3">
        <ProviderAvatar name={provider.fullName} hue={provider.avatarHue} />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold leading-tight">
            {index !== undefined && <span className="mr-1 text-muted-foreground">{index}.</span>}
            <Link href={`/providers/${provider.slug}`} className="hover:underline">
              {provider.title} {provider.fullName}
            </Link>
          </h3>
          <p className="text-sm text-muted-foreground">
            {specialty} · {provider.yearsInPractice} {t.common.years}
          </p>
        </div>
        <div className="text-right">
          <div className="font-semibold text-primary">
            {formatVnd(provider.consultationFeeVnd, locale)}
          </div>
          <div className="text-xs text-muted-foreground">{t.common.fee}</div>
        </div>
      </div>
      <ul className="grid grid-cols-1 gap-1 text-sm text-muted-foreground">
        <li className="flex items-center gap-2">
          <Building2 className="size-4 shrink-0" aria-hidden />
          <span className="truncate">{provider.clinic.name}</span>
        </li>
        <li className="flex items-center gap-2">
          <MapPin className="size-4 shrink-0" aria-hidden />
          <span className="truncate">
            {provider.clinic.district}, {provider.clinic.city}
          </span>
        </li>
        <li className="flex items-center gap-2">
          <Languages className="size-4 shrink-0" aria-hidden />
          <span>{provider.languages.map((code) => languageName(code, locale)).join(', ')}</span>
        </li>
      </ul>
      <div className="flex flex-wrap gap-1.5">
        {provider.consultationTypes.map((type) => (
          <Badge key={type} variant="secondary" className="gap-1">
            {type === 'VIDEO' && <Video className="size-3" aria-hidden />}
            {type === 'VIDEO' ? t.common.video : t.common.inPerson}
          </Badge>
        ))}
      </div>
      {provider.nextSlots.length > 0 ? (
        <div>
          <p className="mb-1.5 flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <CalendarClock className="size-3.5" aria-hidden />
            {t.cards.nextSlots}
          </p>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
            {provider.nextSlots.slice(0, 4).map((slot) => (
              <Button
                key={slot.id}
                size="sm"
                variant="outline"
                className="h-auto flex-col gap-0 px-2 py-1 text-xs"
                disabled={disabled || !onSelectSlot}
                onClick={() => onSelectSlot?.(slot)}
                data-testid="slot-chip"
              >
                <span className="font-semibold">{slot.localTime}</span>
                <span className="text-[11px] font-normal text-muted-foreground">
                  {formatShortDate(slot.localDate, locale)}
                </span>
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t.cards.noSlots}</p>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        {onShowSlots && (
          <Button size="sm" onClick={onShowSlots} disabled={disabled}>
            {t.cards.showSlots}
          </Button>
        )}
        <Button size="sm" variant="ghost" asChild>
          <Link href={`/providers/${provider.slug}`}>{t.cards.details}</Link>
        </Button>
        {onToggleSelect && (
          <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="size-4 accent-[var(--primary)]"
              checked={selected ?? false}
              onChange={onToggleSelect}
              disabled={disabled}
            />
            {t.cards.selectToCompare}
          </label>
        )}
      </div>
    </article>
  );
}
