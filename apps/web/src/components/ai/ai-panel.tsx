'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { AiMode } from '@careguide/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useAi } from '@/lib/ai-client';
import { modeProblem } from '@/lib/ai-mode';
import { errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n/client';
import { ByokPanel } from './byok-panel';
import { useQuota } from './mode-switcher';
import { TurnstileCheck } from './turnstile';

/** Runs one request at a time and keeps the message to show for it. */
export function useAction() {
  const { t } = useI18n();
  const { refresh } = useAi();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const run = async (action: () => Promise<string | void>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await action();
      if (text) setMessage({ text, ok: true });
    } catch (error) {
      setMessage({
        text: errorMessage(error, { ...t.ai.errors, generic: t.assistant.error }),
        ok: false,
      });
      void refresh();
    } finally {
      setBusy(false);
    }
  };
  return { busy, message, setMessage, run };
}

export function ActionMessage({ message }: { message: { text: string; ok: boolean } | null }) {
  return (
    <p
      role="status"
      data-testid="ai-message"
      className={message?.ok ? 'text-sm' : 'text-sm text-destructive'}
    >
      {message?.text}
    </p>
  );
}

/** The one place where codes and keys are entered. */
export function AiPanel() {
  const { t } = useI18n();
  const { status, failed, refresh } = useAi();
  /** Result of a sign-in at the provider. Read once; the address is cleaned at once. */
  const [signIn, setSignIn] = useState<'connected' | 'failed' | null>(null);

  useEffect(() => {
    void refresh();
    const url = new URL(window.location.href);
    const result = url.searchParams.get('ai');
    if (!result) return;
    if (result === 'connected' || result === 'failed') setSignIn(result);
    url.searchParams.delete('ai');
    window.history.replaceState(null, '', url);
  }, [refresh]);

  return (
    <section
      id="ai"
      aria-labelledby="s-ai"
      className="grid scroll-mt-20 gap-4 rounded-lg border bg-card p-4"
      data-testid="ai-panel"
    >
      <div>
        <h2 id="s-ai" className="text-lg font-semibold">
          {t.ai.title}
        </h2>
        <p className="text-sm text-muted-foreground">{t.ai.intro}</p>
      </div>
      {status ? (
        <>
          <ModeCard mode="demo" model={status.demo.model} />
          <ModeCard mode="sponsored" model={status.sponsored.model}>
            <Invitation />
          </ModeCard>
          <ModeCard mode="byok" model={status.byok.connection?.model ?? null}>
            {status.byok.enabled && <ByokPanel signIn={signIn} />}
          </ModeCard>
        </>
      ) : failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
          {t.ai.loadFailed}
          <Button size="sm" variant="outline" onClick={() => void refresh()}>
            {t.ai.reload}
          </Button>
        </div>
      ) : (
        <Skeleton className="h-40 w-full" />
      )}
    </section>
  );
}

function ModeCard({
  mode,
  model,
  children,
}: {
  mode: AiMode;
  model: string | null;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const { status, mode: current, choose } = useAi();
  const quota = useQuota(mode);
  const problem = modeProblem(mode, status);
  const copy = t.ai.modes[mode];
  return (
    <section
      id={`ai-${mode}`}
      aria-labelledby={`ai-${mode}-title`}
      className="grid min-w-0 scroll-mt-20 gap-3 rounded-lg border p-4"
      data-testid={`ai-card-${mode}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`ai-${mode}-title`} className="font-semibold">
          {copy.name}
        </h3>
        <Badge variant="outline">{copy.payer}</Badge>
        {current === mode && <Badge>{t.ai.active}</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">{copy.description}</p>
      {model && (
        <p className="text-sm">
          {t.ai.model}: <span className="break-all">{model}</span>
        </p>
      )}
      {quota.length > 0 && (
        <p className="text-sm font-medium tabular-nums" data-testid={`ai-quota-${mode}`}>
          {quota.join(' · ')}
        </p>
      )}
      {problem && (
        <p className="text-sm text-muted-foreground" data-testid={`ai-problem-${mode}`}>
          {t.ai.errors[problem]}
        </p>
      )}
      {children}
      {(!problem || current === mode) && (
        <div className="flex flex-wrap gap-2">
          {current !== mode && (
            <Button variant="outline" onClick={() => choose(mode)} data-testid={`ai-use-${mode}`}>
              {t.ai.use}
            </Button>
          )}
          {current === mode && (
            <Button asChild>
              <Link href="/assistant" data-testid="ai-open-chat">
                {t.ai.openChat}
              </Link>
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function Invitation() {
  const { t } = useI18n();
  const { status, post, choose } = useAi();
  const { busy, message, run } = useAction();
  const [code, setCode] = useState('');
  const [human, setHuman] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { enabled, grant } = status!.sponsored;
  const siteKey = status!.turnstileSiteKey;
  const minutes = status!.limits.turnMinutes;
  if (!enabled || grant?.state === 'active') return null;
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const entered = code;
        setCode('');
        void run(async () => {
          await post('invitation', {
            code: entered,
            ...(human ? { turnstileToken: human } : {}),
          });
        }).finally(() => {
          // A token works once.
          setHuman(null);
          setAttempt((n) => n + 1);
        });
      }}
    >
      {grant?.state === 'exhausted' && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => choose('demo')}>
            {t.ai.continueDemo}
          </Button>
          {status!.byok.enabled && (
            <Button asChild variant="outline">
              <a href="#ai-byok">{t.ai.useOwnKey}</a>
            </Button>
          )}
        </div>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="invitation-code">{t.ai.invitation.label}</Label>
        <Input
          id="invitation-code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={80}
          aria-describedby="invitation-hint"
          className="max-w-md font-mono"
        />
        <p id="invitation-hint" className="text-sm text-muted-foreground">
          {t.ai.invitation.before(status!.limits.turnsPerInvitation, minutes)}{' '}
          {t.ai.invitation.turn}
        </p>
      </div>
      {siteKey && code.trim().length >= 8 && (
        <TurnstileCheck key={attempt} siteKey={siteKey} action="redeem" onToken={setHuman} />
      )}
      <div>
        <Button
          type="submit"
          disabled={busy || code.trim().length < 8 || (siteKey !== null && !human)}
          data-testid="ai-redeem"
        >
          {t.ai.invitation.redeem(minutes)}
        </Button>
      </div>
      <ActionMessage message={message} />
    </form>
  );
}
