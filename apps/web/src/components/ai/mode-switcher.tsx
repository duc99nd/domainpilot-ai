'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Settings2 } from 'lucide-react';
import type { AiMode } from '@careguide/shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useAi, useCountdown } from '@/lib/ai-client';
import { clock, modeProblem } from '@/lib/ai-mode';
import { useI18n } from '@/lib/i18n/client';
import { cn } from '@/lib/utils';

export const AI_MODES: AiMode[] = ['demo', 'sponsored', 'byok'];

/** What is left in a mode: turns or requests, and time. Empty for the demo. */
export function useQuota(mode: AiMode): string[] {
  const { t } = useI18n();
  const { status } = useAi();
  const grant = mode === 'sponsored' ? status?.sponsored.grant : null;
  const connection = mode === 'byok' ? status?.byok.connection : null;
  const left = useCountdown(
    grant?.state === 'active' ? grant.expiresAt : (connection?.idleExpiresAt ?? null),
  );
  const time = left === null ? [] : [t.ai.timeLeft(clock(left))];
  // Turns of an invitation whose time is over cannot be used any more.
  if (grant && (grant.state === 'active' || grant.turnsLeft === 0))
    return [t.ai.turnsLeft(grant.turnsLeft), ...time];
  if (connection?.state === 'active')
    return [t.ai.requestsLeft(connection.usage.callLimit - connection.usage.calls), ...time];
  return [];
}

/** Mode of the chat, with the way to another one. */
export function ModeSwitcher({ disabled }: { disabled?: boolean }) {
  const { t } = useI18n();
  const { status, mode, choose, refresh } = useAi();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<AiMode>(mode);
  const quota = useQuota(mode);

  useEffect(() => void refresh(), [refresh]);

  const model = {
    demo: null,
    sponsored: status?.sponsored.model,
    byok: status?.byok.connection?.model,
  };
  const { name } = t.ai.modes[mode];
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setPicked(mode);
        if (next) void refresh();
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          aria-label={t.ai.switcher.label([name, ...quota].join(', '))}
          data-testid="ai-mode"
          data-mode={mode}
        >
          <Settings2 aria-hidden />
          {name}
          {mode === 'sponsored' && quota.length > 0 && (
            <span className="text-muted-foreground">{status?.sponsored.grant?.turnsLeft}</span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t.ai.switcher.title}</DialogTitle>
          <DialogDescription>{t.ai.switcher.hint}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (picked !== mode) choose(picked);
            setOpen(false);
          }}
        >
          <fieldset className="grid gap-2">
            <legend className="sr-only">{t.ai.switcher.title}</legend>
            {AI_MODES.map((m) => {
              const problem = modeProblem(m, status);
              const copy = t.ai.modes[m];
              return (
                <label
                  key={m}
                  className={cn(
                    'flex gap-3 rounded-lg border p-3 text-sm has-checked:border-primary has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50',
                    problem ? 'bg-muted/50' : 'cursor-pointer',
                  )}
                >
                  <input
                    type="radio"
                    name="ai-mode"
                    value={m}
                    checked={picked === m}
                    disabled={problem !== null && m !== mode}
                    onChange={() => setPicked(m)}
                    className="mt-1 accent-primary"
                    data-testid={`ai-pick-${m}`}
                  />
                  <span className="grid gap-0.5">
                    <span className="font-medium">
                      {copy.name} · {copy.payer}
                    </span>
                    {model[m] && (
                      <span className="text-muted-foreground">
                        {t.ai.model}: {model[m]}
                      </span>
                    )}
                    <span className="text-muted-foreground">
                      {problem ? t.ai.errors[problem] : copy.description}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <DialogFooter>
            <Button asChild variant="outline">
              <Link href="/settings#ai">{t.ai.settingsLink}</Link>
            </Button>
            <Button type="submit" data-testid="ai-apply">
              {t.ai.switcher.apply}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
