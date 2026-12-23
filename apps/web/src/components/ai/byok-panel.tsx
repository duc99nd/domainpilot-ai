'use client';

import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { AiConnectionInfo, AiProviderInfo } from '@careguide/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAi, useCountdown } from '@/lib/ai-client';
import { clock } from '@/lib/ai-mode';
import { useI18n } from '@/lib/i18n/client';
import { ActionMessage, useAction } from './ai-panel';
import { TurnstileCheck } from './turnstile';

const SELECT =
  'h-9 w-full max-w-md rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50';

/** Connection to the visitor's own provider account: connect, allow costs, watch, disconnect. */
export function ByokPanel({ signIn }: { signIn: 'connected' | 'failed' | null }) {
  const { t } = useI18n();
  const { status, post, mode, choose } = useAi();
  const { busy, message, setMessage, run } = useAction();
  const { connection, providers } = status!.byok;
  const provider = providers.find((p) => p.id === connection?.provider);
  /** Kept after disconnecting, because the credential still exists at the provider. */
  const [revoke, setRevoke] = useState<AiProviderInfo | null>(null);

  useEffect(() => {
    if (!signIn) return;
    setMessage({ text: t.ai.byok[signIn], ok: signIn === 'connected' });
    // Back from the provider, the page would open at its top, far from the next step.
    document.getElementById('ai-byok')?.scrollIntoView();
  }, [signIn, setMessage, t]);

  return (
    <div className="grid gap-4">
      {connection && provider ? (
        <>
          <Usage connection={connection} provider={provider} />
          {connection.state === 'blocked' ? (
            <p className="text-sm font-medium" data-testid="byok-blocked">
              {t.ai.byok.blocked}
            </p>
          ) : (
            <Consent
              key={connection.version}
              connection={connection}
              provider={provider}
              onAllowed={() => setMessage(null)}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={busy || connection.state === 'blocked'}
              data-testid="byok-test"
              onClick={() =>
                void run(async () => {
                  await post('byok/test', { connectionId: connection.id });
                  return t.ai.byok.testOk;
                })
              }
            >
              {t.ai.byok.test}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              data-testid="byok-disconnect"
              onClick={() =>
                void run(async () => {
                  await post('byok/disconnect');
                  setRevoke(provider);
                  // Never on to the owner's budget: the demo costs nobody anything.
                  if (mode === 'byok') choose('demo');
                  return t.ai.byok.disconnected;
                })
              }
            >
              {t.ai.byok.disconnect}
            </Button>
            <RevokeLink provider={provider} />
          </div>
        </>
      ) : (
        <Connect
          busy={busy}
          run={async (action) => {
            setRevoke(null);
            await run(action);
          }}
        />
      )}
      <ActionMessage message={message} />
      {revoke && !connection && <RevokeLink provider={revoke} />}
    </div>
  );
}

function RevokeLink({ provider }: { provider: AiProviderInfo }) {
  const { t } = useI18n();
  return (
    <a
      href={provider.revokeUrl}
      target="_blank"
      rel="noreferrer noopener"
      className="text-sm underline underline-offset-4"
      data-testid="byok-revoke"
    >
      {t.ai.byok.revoke(provider.label)}
    </a>
  );
}

function Connect({
  busy,
  run,
}: {
  busy: boolean;
  run: (action: () => Promise<string | void>) => Promise<void>;
}) {
  const { t } = useI18n();
  const { status, post } = useAi();
  const { providers } = status!.byok;
  const [providerId, setProviderId] = useState(providers[0]?.id ?? '');
  const provider = providers.find((p) => p.id === providerId) ?? providers[0];
  const [chosen, setChosen] = useState<'oauth' | 'manual'>('oauth');
  const method = provider?.methods.includes(chosen) ? chosen : provider?.methods[0];
  const [human, setHuman] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [visible, setVisible] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  // Not in the state of React: the key exists in this field only until it is sent.
  const keyField = useRef<HTMLInputElement>(null);
  const takeKey = () => {
    const value = keyField.current?.value.trim() ?? '';
    if (keyField.current) keyField.current.value = '';
    setHasKey(false);
    setVisible(false);
    return value;
  };
  if (!provider) return null;
  const siteKey = method === 'oauth' ? status!.turnstileSiteKey : null;

  return (
    <form
      className="grid gap-4"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (method === 'manual') {
          const key = takeKey();
          return void run(async () => {
            await post('byok/key', { provider: provider.id, key });
            return t.ai.byok.connected;
          });
        }
        if (siteKey && !human) return setReady(true);
        void run(async () => {
          const { url } = (await post('byok/start', {
            provider: provider.id,
            returnTo: 'settings',
            ...(human ? { turnstileToken: human } : {}),
          })) as unknown as { url: string };
          window.location.assign(url);
        }).finally(() => {
          setHuman(null);
          setAttempt((n) => n + 1);
        });
      }}
    >
      <div className="rounded-lg bg-muted p-3 text-sm">
        <h4 className="font-medium">{t.ai.byok.before}</h4>
        <ul className="mt-1 grid list-disc gap-1 pl-5">
          {t.ai.byok.facts.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="byok-provider">{t.ai.byok.provider}</Label>
        <select
          id="byok-provider"
          className={SELECT}
          value={provider.id}
          onChange={(e) => {
            takeKey();
            setProviderId(e.target.value);
          }}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      {provider.methods.length > 1 && (
        <fieldset className="flex flex-wrap gap-4 text-sm">
          <legend className="mb-1.5 font-medium">{t.ai.byok.method}</legend>
          {provider.methods.map((m) => (
            <label key={m} className="flex items-center gap-2">
              <input
                type="radio"
                name="byok-method"
                className="accent-primary"
                checked={method === m}
                data-testid={`byok-method-${m}`}
                onChange={() => {
                  takeKey();
                  setChosen(m);
                }}
              />
              {m === 'oauth' ? t.ai.byok.oauth(provider.label) : t.ai.byok.manual}
            </label>
          ))}
        </fieldset>
      )}
      {method === 'manual' && (
        <div className="grid gap-1.5">
          <Label htmlFor="byok-key">{t.ai.byok.key}</Label>
          <div className="flex max-w-md gap-2">
            <Input
              id="byok-key"
              ref={keyField}
              type={visible ? 'text' : 'password'}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={300}
              data-1p-ignore
              data-lpignore="true"
              aria-describedby="byok-key-hint"
              onChange={(e) => setHasKey(e.target.value.trim().length >= 8)}
            />
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-pressed={visible}
              aria-label={visible ? t.ai.byok.hideKey : t.ai.byok.showKey}
              onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeOff /> : <Eye />}
            </Button>
          </div>
          <p id="byok-key-hint" className="text-sm text-muted-foreground">
            {t.ai.byok.keyHint}
          </p>
        </div>
      )}
      {siteKey && ready && (
        <TurnstileCheck key={attempt} siteKey={siteKey} action="connect" onToken={setHuman} />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          data-testid="byok-connect"
          disabled={
            busy || (method === 'manual' && !hasKey) || (siteKey !== null && ready && !human)
          }
        >
          {method === 'manual' ? t.ai.byok.connect : t.ai.byok.oauth(provider.label)}
        </Button>
        <span className="text-sm text-muted-foreground">{t.ai.byok.connectNote}</span>
      </div>
    </form>
  );
}

function Usage({
  connection,
  provider,
}: {
  connection: AiConnectionInfo;
  provider: AiProviderInfo;
}) {
  const { t } = useI18n();
  const { status } = useAi();
  const idle = useCountdown(connection.idleExpiresAt);
  const { usage, credentialLimit: limit } = connection;
  const copy = t.ai.byok;
  const tokens = (count: number | null) => count ?? (usage.calls === 0 ? 0 : copy.unknown);
  return (
    <div className="grid gap-2 text-sm" data-testid="byok-usage">
      <h4 className="font-medium">{copy.usage}</h4>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
        <dt className="text-muted-foreground">{copy.provider}</dt>
        <dd>
          {provider.label}
          {idle !== null && (
            <span className="block text-muted-foreground tabular-nums">
              {copy.idle(clock(idle))}
            </span>
          )}
        </dd>
        <dt className="text-muted-foreground">{copy.requestsLabel}</dt>
        <dd>{copy.requests(usage.calls, usage.callLimit)}</dd>
        <dt className="text-muted-foreground">{copy.amount}</dt>
        <dd>
          {copy.spent(usage.reservedUsd, connection.maxCostUsd)}
          <span className="block text-muted-foreground">
            {usage.unknownCalls > 0 ? copy.unknownCalls(usage.unknownCalls) : copy.spentHint}
          </span>
        </dd>
        <dt className="text-muted-foreground">{copy.tokens}</dt>
        <dd>
          {tokens(usage.inputTokens)} / {tokens(usage.outputTokens)}
        </dd>
      </dl>
      <p className="text-muted-foreground">
        {copy.daily(status!.byok.limits.callsPerDay)}{' '}
        {limit
          ? copy.credentialLimit(limit.limitUsd, limit.remainingUsd, limit.reset)
          : copy.noCredentialLimit}
      </p>
    </div>
  );
}

function Consent({
  connection,
  provider,
  onAllowed,
}: {
  connection: AiConnectionInfo;
  provider: AiProviderInfo;
  /** The hint to choose a model and a limit has done its work. */
  onAllowed: () => void;
}) {
  const { t } = useI18n();
  const { status, post, mode, choose } = useAi();
  const { busy, message, run } = useAction();
  const [model, setModel] = useState(connection.model ?? provider.models[0]?.id ?? '');
  const [amount, setAmount] = useState(String(connection.maxCostUsd));
  const [accepted, setAccepted] = useState(false);
  const max = status!.byok.limits.maxCostCeilingUsd;
  const maxCostUsd = Number(amount.replace(',', '.'));
  const valid = amount.trim() !== '' && maxCostUsd >= 0 && maxCostUsd <= max;
  const info = provider.models.find((m) => m.id === model);
  const copy = t.ai.byok;

  const form = (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await post('byok/consent', { connectionId: connection.id, model, maxCostUsd, accepted });
          onAllowed();
          // Another version of the connection: a running conversation does not move over to it.
          if (mode === 'byok') choose('byok');
        });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="byok-model">{t.ai.model}</Label>
        <select
          id="byok-model"
          className={SELECT}
          value={model}
          onChange={(e) => setModel(e.target.value)}
        >
          {provider.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        {info && (
          <p className="text-sm text-muted-foreground">
            {copy.price(info.inputUsdPerMTok, info.outputUsdPerMTok)}.{' '}
            {copy.reviewed(provider.priceReviewedOn)}{' '}
            <a
              href={provider.priceSource}
              target="_blank"
              rel="noreferrer noopener"
              className="underline underline-offset-4"
            >
              {copy.priceSource}
            </a>
          </p>
        )}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="byok-limit">{copy.limit}</Label>
        <Input
          id="byok-limit"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          aria-invalid={!valid}
          aria-describedby="byok-limit-hint"
          className="max-w-32"
        />
        <p id="byok-limit-hint" className="text-sm text-muted-foreground">
          {copy.limitHint(max)}
        </p>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1 accent-primary"
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
          data-testid="byok-accept"
        />
        {copy.accept(provider.label)}
      </label>
      <div>
        <Button type="submit" disabled={busy || !accepted || !valid} data-testid="byok-allow">
          {copy.allow}
        </Button>
      </div>
      <ActionMessage message={message} />
    </form>
  );
  if (connection.state === 'connected')
    return (
      <div className="grid gap-3 rounded-lg border border-primary/40 p-3">
        <h4 className="font-medium">{copy.consentTitle}</h4>
        {form}
      </div>
    );
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer text-sm font-medium">{copy.consentAgain}</summary>
      <div className="mt-3">{form}</div>
    </details>
  );
}
