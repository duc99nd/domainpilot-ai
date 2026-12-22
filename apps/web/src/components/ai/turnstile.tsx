'use client';

import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/lib/i18n/client';

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface Turnstile {
  render(
    element: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      language: string;
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ): string;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let loading: Promise<Turnstile> | null = null;
/** Loaded only when a visitor opens a form that needs it, never while browsing the demo. */
function loadTurnstile(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile is missing'));
    script.onerror = () => reject(new Error('Turnstile was not loaded'));
    document.head.append(script);
  }).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

export function TurnstileCheck({
  siteKey,
  action,
  onToken,
}: {
  siteKey: string;
  action: 'redeem' | 'connect';
  onToken: (token: string | null) => void;
}) {
  const { t, locale } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const report = useRef(onToken);
  report.current = onToken;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let widget: string | null = null;
    let gone = false;
    void loadTurnstile().then(
      (turnstile) => {
        if (gone || !box.current) return;
        widget = turnstile.render(box.current, {
          sitekey: siteKey,
          action,
          language: locale,
          callback: (token) => report.current(token),
          'expired-callback': () => report.current(null),
          'error-callback': () => setFailed(true),
        });
      },
      () => setFailed(true),
    );
    return () => {
      gone = true;
      if (widget) window.turnstile?.remove(widget);
    };
  }, [siteKey, action, locale]);

  return (
    <div className="grid gap-2 text-sm">
      <p className="text-muted-foreground">{t.ai.human}</p>
      <div ref={box} data-testid={`turnstile-${action}`} />
      {failed && (
        <p role="alert" className="text-destructive">
          {t.ai.humanFailed}
        </p>
      )}
    </div>
  );
}
