import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  ArrowLeft,
  Banknote,
  Building2,
  Clock,
  Languages,
  MapPin,
  MessageCircle,
  Phone,
  ShieldCheck,
  Video,
} from 'lucide-react';
import { SPOKEN_LANGUAGES, type ProviderDetails } from '@careguide/shared';
import { OpeningHours } from '@/components/assistant/chat-cards';
import { ProviderAvatar } from '@/components/cards/provider-avatar';
import { BookingPanel } from '@/components/pages/booking-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { serverApi } from '@/lib/server-api';
import { formatVnd } from '@/lib/format';
import { getDictionary } from '@/lib/i18n/server';

type Params = Promise<{ slug: string }>;

async function loadProvider(slug: string): Promise<ProviderDetails> {
  try {
    return await serverApi<ProviderDetails>(`/providers/${encodeURIComponent(slug)}`);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.code === 'NOT_FOUND')) notFound();
    throw err;
  }
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const { t } = await getDictionary();
  try {
    const provider = await serverApi<ProviderDetails>(`/providers/${encodeURIComponent(slug)}`);
    return { title: `${provider.title} ${provider.fullName}` };
  } catch {
    return { title: t.provider.notFound };
  }
}

function languageName(code: string, locale: 'vi' | 'en'): string {
  if (code === 'vi') return locale === 'vi' ? 'Tiếng Việt' : 'Vietnamese';
  const entry = SPOKEN_LANGUAGES.find((l) => l.code === code);
  return entry ? (locale === 'vi' ? entry.nameVi : entry.nameEn) : code;
}

export default async function ProviderPage({ params }: { params: Params }) {
  const { slug } = await params;
  const [{ t, locale }, provider] = await Promise.all([getDictionary(), loadProvider(slug)]);
  const clinic = provider.clinicDetails;
  const specialty = locale === 'vi' ? provider.specialty.nameVi : provider.specialty.nameEn;
  const bio = locale === 'vi' ? provider.bioVi : provider.bioEn;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-16" data-testid="provider-details">
      <Link
        href="/providers"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden />
        {t.pages.backToDirectory}
      </Link>
      <header className="mb-6 flex flex-wrap items-start gap-4">
        <ProviderAvatar name={provider.fullName} hue={provider.avatarHue} />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold">
            {provider.title} {provider.fullName}
          </h1>
          <p className="text-muted-foreground">
            {specialty} · {provider.yearsInPractice} {t.common.years}
          </p>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
            <li className="flex items-center gap-1.5">
              <Banknote className="size-4 text-muted-foreground" aria-hidden />
              <span className="sr-only">{t.common.fee}: </span>
              <span className="font-semibold text-primary">
                {formatVnd(provider.consultationFeeVnd, locale)}
              </span>
            </li>
            <li className="flex items-center gap-1.5">
              <Languages className="size-4 text-muted-foreground" aria-hidden />
              <span className="sr-only">{t.common.languagesSpoken}: </span>
              {provider.languages.map((code) => languageName(code, locale)).join(', ')}
            </li>
          </ul>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {provider.consultationTypes.map((type) => (
              <Badge key={type} variant="secondary" className="gap-1">
                {type === 'VIDEO' && <Video className="size-3" aria-hidden />}
                {type === 'VIDEO' ? t.common.video : t.common.inPerson}
              </Badge>
            ))}
          </div>
        </div>
        <Button asChild variant="outline">
          <Link href="/assistant">
            <MessageCircle aria-hidden />
            {t.provider.askAssistant}
          </Link>
        </Button>
      </header>

      <div className="grid gap-6 lg:grid-cols-[1fr_24rem]">
        <div className="grid content-start gap-6">
          <section aria-labelledby="about" className="rounded-lg border bg-card p-4">
            <h2 id="about" className="mb-2 text-lg font-semibold">
              {t.provider.about}
            </h2>
            <p className="text-pretty text-muted-foreground">{bio}</p>
          </section>

          <section aria-labelledby="services" className="rounded-lg border bg-card p-4">
            <h2 id="services" className="mb-2 text-lg font-semibold">
              {t.provider.services}
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="services-table">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t.pages.serviceName}
                    </th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">
                      {t.pages.servicePrice}
                    </th>
                    <th scope="col" className="py-2 text-right font-medium">
                      {t.pages.serviceDuration}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {provider.services.map((s) => (
                    <tr key={s.code} className="border-b last:border-0">
                      <td className="py-2 pr-3">{locale === 'vi' ? s.nameVi : s.nameEn}</td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap">
                        {formatVnd(s.priceVnd, locale)}
                      </td>
                      <td className="py-2 text-right whitespace-nowrap">
                        {s.durationMin} {t.provider.minutes}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section
            aria-labelledby="clinic-info"
            className="rounded-lg border bg-card p-4"
            data-testid="clinic-info"
          >
            <h2 id="clinic-info" className="mb-3 text-lg font-semibold">
              {t.provider.clinicInfo}
            </h2>
            <p className="flex items-center gap-2 font-medium">
              <Building2 className="size-4 text-muted-foreground" aria-hidden />
              {clinic.name}
            </p>
            <ul className="mt-2 grid gap-1.5 text-sm text-muted-foreground">
              <li className="flex items-start gap-2">
                <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden />
                {clinic.address}
              </li>
              <li className="flex items-center gap-2">
                <Phone className="size-4 shrink-0" aria-hidden />
                <span>
                  {t.provider.phone}: {clinic.phone}
                </span>
              </li>
              <li className="flex items-center gap-2">
                <ShieldCheck className="size-4 shrink-0" aria-hidden />
                <span>
                  {t.provider.demoInsurance}:{' '}
                  {clinic.acceptsDemoInsurance ? t.pages.yes : t.pages.no}
                </span>
              </li>
            </ul>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <h3 className="mb-1.5 flex items-center gap-1 text-sm font-medium">
                  <Clock className="size-4" aria-hidden />
                  {t.cards.openingHours}
                </h3>
                <OpeningHours hours={clinic.openingHours} />
              </div>
              <div className="grid content-start gap-3">
                <div>
                  <h3 className="mb-1.5 text-sm font-medium">{t.provider.payment}</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {clinic.paymentMethods.map((m) => (
                      <Badge key={m} variant="outline">
                        {t.pages.paymentMethods[m] ?? m}
                      </Badge>
                    ))}
                  </div>
                </div>
                <div>
                  <h3 className="mb-1.5 text-sm font-medium">{t.provider.amenities}</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {clinic.amenities.map((a) => (
                      <Badge key={a} variant="outline">
                        {t.pages.amenityNames[a] ?? a}
                      </Badge>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
        <aside className="lg:sticky lg:top-20 lg:self-start">
          <BookingPanel slug={provider.slug} />
        </aside>
      </div>
    </div>
  );
}
