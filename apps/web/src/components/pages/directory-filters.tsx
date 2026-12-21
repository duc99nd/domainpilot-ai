'use client';

import { useState, type FormEvent } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { SlidersHorizontal, X } from 'lucide-react';
import { SPOKEN_LANGUAGES } from '@careguide/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/lib/i18n/client';
import { formatVnd } from '@/lib/format';
import { cn } from '@/lib/utils';
import { NativeSelect } from './native-select';

export interface FilterOptions {
  specialties: Array<{ code: string; nameVi: string; nameEn: string }>;
  districts: Array<{ districtSlug: string; district: string }>;
  clinics: Array<{ slug: string; name: string }>;
}

const FEES = [300_000, 500_000, 800_000, 1_200_000];
const FILTER_KEYS = [
  'specialty',
  'district',
  'clinic',
  'language',
  'consultationType',
  'date',
  'timeOfDay',
  'maxFee',
  'q',
  'sort',
] as const;

/** Filter form that keeps all state in the URL query (server component re-fetches on change). */
export function DirectoryFilters({ options }: { options: FilterOptions }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [prevQ, setPrevQ] = useState(params.get('q') ?? '');
  const urlQ = params.get('q') ?? '';
  if (urlQ !== prevQ) {
    // URL changed from outside (reset / back button): resync the text box.
    setPrevQ(urlQ);
    setQuery(urlQ);
  }
  const active = FILTER_KEYS.some((k) => params.get(k));

  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    next.delete('page');
    const qs = next.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  const field = (key: (typeof FILTER_KEYS)[number]) => params.get(key) ?? '';
  const any = <option value="">{t.directory.any}</option>;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    update({ q: query.trim() });
  }

  return (
    <section
      aria-label={t.directory.filters}
      data-testid="directory-filters"
      className="rounded-lg border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2 md:hidden">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-controls="directory-filter-fields"
          onClick={() => setOpen((v) => !v)}
        >
          <SlidersHorizontal aria-hidden />
          {t.directory.filters}
        </Button>
      </div>
      <div id="directory-filter-fields" className={cn('mt-3 md:mt-0', !open && 'hidden md:block')}>
        <form onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="f-q">{t.directory.search}</Label>
            <div className="flex gap-2">
              <Input
                id="f-q"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onBlur={() => query.trim() !== urlQ && update({ q: query.trim() })}
              />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="f-specialty">{t.directory.specialty}</Label>
            <NativeSelect
              id="f-specialty"
              value={field('specialty')}
              onChange={(e) => update({ specialty: e.target.value })}
            >
              {any}
              {options.specialties.map((s) => (
                <option key={s.code} value={s.code}>
                  {locale === 'vi' ? s.nameVi : s.nameEn}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="f-district">{t.directory.district}</Label>
            <NativeSelect
              id="f-district"
              value={field('district')}
              onChange={(e) => update({ district: e.target.value })}
            >
              {any}
              {options.districts.map((d) => (
                <option key={d.districtSlug} value={d.districtSlug}>
                  {d.district}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="f-clinic">{t.directory.clinic}</Label>
            <NativeSelect
              id="f-clinic"
              value={field('clinic')}
              onChange={(e) => update({ clinic: e.target.value })}
            >
              {any}
              {options.clinics.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="f-language">{t.directory.language}</Label>
            <NativeSelect
              id="f-language"
              value={field('language')}
              onChange={(e) => update({ language: e.target.value })}
            >
              {any}
              {SPOKEN_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {locale === 'vi' ? l.nameVi : l.nameEn}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="f-type">{t.directory.consultationType}</Label>
            <NativeSelect
              id="f-type"
              value={field('consultationType')}
              onChange={(e) => update({ consultationType: e.target.value })}
            >
              {any}
              <option value="IN_PERSON">{t.common.inPerson}</option>
              <option value="VIDEO">{t.common.video}</option>
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="f-date">{t.directory.date}</Label>
            <Input
              id="f-date"
              type="date"
              value={field('date')}
              onChange={(e) => update({ date: e.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="f-tod">{t.directory.timeOfDay}</Label>
            <NativeSelect
              id="f-tod"
              value={field('timeOfDay')}
              onChange={(e) => update({ timeOfDay: e.target.value })}
            >
              {any}
              <option value="morning">{t.directory.morning}</option>
              <option value="afternoon">{t.directory.afternoon}</option>
              <option value="evening">{t.directory.evening}</option>
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="f-fee">{t.directory.maxFee}</Label>
            <NativeSelect
              id="f-fee"
              value={field('maxFee')}
              onChange={(e) => update({ maxFee: e.target.value })}
            >
              {any}
              {FEES.map((fee) => (
                <option key={fee} value={fee}>
                  {formatVnd(fee, locale)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="f-sort">{t.directory.sort}</Label>
            <NativeSelect
              id="f-sort"
              value={field('sort')}
              onChange={(e) => update({ sort: e.target.value })}
            >
              <option value="">{t.directory.sortFeeAsc}</option>
              <option value="name">{t.directory.sortName}</option>
              <option value="fee_desc">{t.directory.sortFeeDesc}</option>
            </NativeSelect>
          </div>
          <div className="flex items-end">
            <Button
              type="button"
              variant="ghost"
              disabled={!active}
              onClick={() => router.push(pathname, { scroll: false })}
            >
              <X aria-hidden />
              {t.directory.reset}
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}
