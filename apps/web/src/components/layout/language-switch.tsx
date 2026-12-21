'use client';

import { useI18n } from '@/lib/i18n/client';
import { cn } from '@/lib/utils';

export function LanguageSwitch() {
  const { locale, setLocale } = useI18n();
  return (
    <div
      role="group"
      aria-label="Language / Ngôn ngữ"
      className="flex rounded-md border p-0.5 text-xs"
    >
      {(['vi', 'en'] as const).map((value) => (
        <button
          key={value}
          type="button"
          onClick={() => setLocale(value)}
          aria-pressed={locale === value}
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
