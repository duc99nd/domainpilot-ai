'use client';

import Link from 'next/link';
import type { Comparison } from '@careguide/shared';
import { formatSlot, formatVnd } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';
import { languageName } from './provider-card';

export function ComparisonCard({ data }: { data: Comparison }) {
  const { t, locale } = useI18n();
  const minFee = Math.min(...data.providers.map((p) => p.consultationFeeVnd));
  const rows: Array<{
    label: string;
    cell: (p: Comparison['providers'][number]) => React.ReactNode;
  }> = [
    {
      label: t.cards.specialty,
      cell: (p) => (locale === 'vi' ? p.specialty.nameVi : p.specialty.nameEn),
    },
    { label: t.cards.clinic, cell: (p) => p.clinic.name },
    { label: t.cards.district, cell: (p) => p.clinic.district },
    {
      label: t.common.fee,
      cell: (p) => (
        <span
          className={p.consultationFeeVnd === minFee ? 'font-semibold text-success' : undefined}
        >
          {formatVnd(p.consultationFeeVnd, locale)}
        </span>
      ),
    },
    { label: t.cards.experience, cell: (p) => `${p.yearsInPractice} ${t.common.years}` },
    {
      label: t.common.languagesSpoken,
      cell: (p) => p.languages.map((c) => languageName(c, locale)).join(', '),
    },
    {
      label: t.cards.consultation,
      cell: (p) =>
        p.consultationTypes
          .map((c) => (c === 'VIDEO' ? t.common.video : t.common.inPerson))
          .join(', '),
    },
    { label: t.cards.availability, cell: (p) => p.availableSlotCount },
    {
      label: t.cards.nextSlots,
      cell: (p) =>
        p.nextSlots[0]
          ? formatSlot(p.nextSlots[0].localDate, p.nextSlots[0].localTime, locale)
          : '—',
    },
  ];
  return (
    <section data-testid="comparison-card" className="rounded-lg border bg-card">
      <h3 className="border-b px-4 py-3 font-semibold">{t.cards.comparison}</h3>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] text-sm">
          <caption className="sr-only">{t.cards.comparison}</caption>
          <thead>
            <tr className="border-b bg-muted/50">
              <th scope="col" className="px-4 py-2 text-left font-medium text-muted-foreground" />
              {data.providers.map((p) => (
                <th key={p.id} scope="col" className="px-4 py-2 text-left font-semibold">
                  <Link href={`/providers/${p.slug}`} className="hover:underline">
                    {p.title} {p.fullName}
                  </Link>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className="border-b last:border-0">
                <th scope="row" className="px-4 py-2 text-left font-normal text-muted-foreground">
                  {row.label}
                </th>
                {data.providers.map((p) => (
                  <td key={p.id} className="px-4 py-2">
                    {row.cell(p)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t px-4 py-2 text-xs text-muted-foreground">{t.cards.comparisonNote}</p>
    </section>
  );
}
