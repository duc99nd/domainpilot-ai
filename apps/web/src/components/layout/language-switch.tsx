'use client';

import { useI18n } from '@/lib/i18n/client';
import { cn } from '@/lib/utils';

export function LanguageSwitch() {
  const { t, locale, setLocale } = useI18n();
  return (
    <div
      role="group"
      aria-label={t.settings.language}
      className="flex rounded-md border p-0.5 text-xs"
    >
      {(['en', 'vi'] as const).map((value) => (
        <button
          key={value}
          type="button"
          onClick={() => setLocale(value)}
          aria-pressed={locale === value}
          aria-label={value === 'vi' ? t.settingsPage.languageVi : t.settingsPage.languageEn}
          data-testid={`locale-${value}`}
          className={cn(
            'rounded px-2 py-1 font-medium uppercase text-muted-foreground transition-colors',
            locale === value && 'bg-primary text-primary-foreground',
          )}
        >
          {value}
        </button>
      ))}
    </div>
  );
}
