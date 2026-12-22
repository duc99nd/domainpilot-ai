'use client';

import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { DOMAIN_IDS } from '@careguide/shared';
import { AiPanel } from '@/components/ai/ai-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api';
import { useI18n } from '@/lib/i18n/client';
import { readSimulateOutage, writeSimulateOutage } from '@/lib/settings';

interface AssistantInfo {
  provider: string;
  model: string;
  mock: boolean;
  retrievalMode: string;
  embeddingProvider: string;
  failureSimulation: boolean;
}

export function SettingsView() {
  const { t, locale, setLocale } = useI18n();
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [outage, setOutage] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    // localStorage is only readable in the browser, so hydrate after mount.
    setOutage(readSimulateOutage());
    api<AssistantInfo>('/assistant/info')
      .then(setInfo)
      .catch(() => setFailed(true));
  }, []);

  async function deleteAll() {
    setDeleting(true);
    setMessage(null);
    try {
      // "All" means both assistants, whichever one is selected.
      const lists = await Promise.all(
        DOMAIN_IDS.map((d) => api<Array<{ id: string }>>(`/conversations?domain=${d}`)),
      );
      const conversations = lists.flat();
      const results = await Promise.allSettled(
        conversations.map((c) =>
          api<unknown>(`/conversations/${encodeURIComponent(c.id)}`, { method: 'DELETE' }),
        ),
      );
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      setMessage(
        ok === conversations.length
          ? {
              text:
                conversations.length === 0 ? t.settings.deleted : t.settingsPage.deletedCount(ok),
              ok: true,
            }
          : { text: t.settingsPage.deleteFailed, ok: false },
      );
    } catch {
      setMessage({ text: t.settingsPage.deleteFailed, ok: false });
    } finally {
      setDeleting(false);
      setConfirmOpen(false);
    }
  }

  const card = 'grid gap-4 rounded-lg border bg-card p-4';
  return (
    <div className="grid gap-6" data-testid="settings-page">
      <section aria-labelledby="s-lang" className={card}>
        <div>
          <h2 id="s-lang" className="text-lg font-semibold">
            {t.settings.language}
          </h2>
          <p className="text-sm text-muted-foreground">{t.settings.languageHint}</p>
        </div>
        <div role="group" aria-labelledby="s-lang" className="flex gap-2">
          {(['en', 'vi'] as const).map((l) => (
            <Button
              key={l}
              variant={locale === l ? 'default' : 'outline'}
              aria-pressed={locale === l}
              onClick={() => setLocale(l)}
              data-testid={`locale-${l}`}
            >
              {l === 'vi' ? t.settingsPage.languageVi : t.settingsPage.languageEn}
            </Button>
          ))}
        </div>
      </section>

      <AiPanel />

      <section aria-labelledby="s-assistant" className={card} data-testid="assistant-info">
        <h2 id="s-assistant" className="text-lg font-semibold">
          {t.settings.assistant}
        </h2>
        {failed ? (
          <p role="alert" className="text-sm text-destructive">
            {t.settingsPage.loadFailed}
          </p>
        ) : !info ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
              <dt className="text-muted-foreground">{t.settings.provider}</dt>
              <dd className="flex flex-wrap items-center gap-2">
                {info.provider}
                <Badge variant={info.mock ? 'outline' : 'secondary'}>
                  {info.mock ? t.settingsPage.mock : t.settingsPage.live}
                </Badge>
              </dd>
              <dt className="text-muted-foreground">{t.settings.model}</dt>
              <dd>{info.model}</dd>
              <dt className="text-muted-foreground">{t.settings.retrieval}</dt>
              <dd>{info.retrievalMode}</dd>
              <dt className="text-muted-foreground">{t.settings.embeddings}</dt>
              <dd>{info.embeddingProvider}</dd>
            </dl>
            {info.mock && (
              <p className="text-sm text-muted-foreground">{t.assistant.source.rules.hint}</p>
            )}
            {info.failureSimulation && (
              <div className="flex items-start justify-between gap-4 border-t pt-4">
                <div>
                  <Label htmlFor="outage-switch">{t.settings.simulateOutage}</Label>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t.settings.simulateOutageHint} {t.settingsPage.outageNote}
                  </p>
                </div>
                <Switch
                  id="outage-switch"
                  data-testid="outage-switch"
                  checked={outage}
                  onCheckedChange={(value) => {
                    setOutage(value);
                    writeSimulateOutage(value);
                  }}
                />
              </div>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="s-session" className={card}>
        <div>
          <h2 id="s-session" className="text-lg font-semibold">
            {t.settings.session}
          </h2>
          <p className="text-sm text-muted-foreground">{t.settings.sessionHint}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="destructive"
            onClick={() => setConfirmOpen(true)}
            data-testid="delete-history"
          >
            <Trash2 aria-hidden />
            {t.settings.deleteHistory}
          </Button>
          {message && (
            <p
              role="status"
              className={message.ok ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}
            >
              {message.text}
            </p>
          )}
        </div>
      </section>

      <Dialog open={confirmOpen} onOpenChange={(open) => !deleting && setConfirmOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.settingsPage.confirmTitle}</DialogTitle>
            <DialogDescription>{t.settingsPage.confirmBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={deleting}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void deleteAll()}
              disabled={deleting}
              data-testid="confirm-delete-history"
            >
              {deleting ? t.settingsPage.deleting : t.settings.deleteHistory}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
