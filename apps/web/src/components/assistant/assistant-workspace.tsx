'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { History, MessageSquarePlus, Trash2 } from 'lucide-react';
import type { AiMode, DomainId } from '@careguide/shared';
import { ModeSwitcher } from '@/components/ai/mode-switcher';
import { DOMAIN_ICONS } from '@/components/layout/domain-icons';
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
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useAi } from '@/lib/ai-client';
import { api } from '@/lib/api';
import type { CareMessage } from '@/lib/chat-types';
import { assistantHref } from '@/lib/domain';
import { useDomain } from '@/lib/domain-client';
import { formatDateTime } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';
import { cn } from '@/lib/utils';
import { ChatThread } from './chat-thread';

interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
}

interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: Array<{ type: string; text?: string; data?: unknown }>;
  meta: CareMessage['metadata'] | null;
}

/** Stored parts use the same `data-*` names as the stream, so they map straight onto UI messages. */
function toUiMessages(stored: StoredMessage[]): CareMessage[] {
  return stored.map((m) => ({
    id: m.id,
    role: m.role,
    metadata: m.meta ?? undefined,
    parts: m.parts.map((p) =>
      p.type === 'text'
        ? { type: 'text' as const, text: p.text ?? '' }
        : { type: p.type, data: p.data },
    ),
  })) as CareMessage[];
}

interface ActiveConversation {
  id: string;
  messages: CareMessage[];
  /** Mode of a stored conversation; null for a new one, which takes the current mode. */
  aiMode: AiMode | null;
}

const blank = (): ActiveConversation => ({ id: crypto.randomUUID(), messages: [], aiMode: null });

/** One workspace per domain: nothing in its state survives a switch to the other one. */
export function AssistantWorkspace() {
  const domain = useDomain();
  return <DomainWorkspace key={domain} domain={domain} />;
}

function DomainWorkspace({ domain }: { domain: DomainId }) {
  const { t, locale } = useI18n();
  const copy = t.domains[domain].assistant;
  const Icon = DOMAIN_ICONS[domain];
  const router = useRouter();
  const params = useSearchParams();
  const requested = params.get('c');
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [active, setActive] = useState<ActiveConversation | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  /** The conversation of the address could not be loaded. The number counts new tries. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [removing, setRemoving] = useState<ConversationSummary | null>(null);
  const [removeState, setRemoveState] = useState<'idle' | 'busy' | 'failed'>('idle');

  const refresh = useCallback(() => {
    api<ConversationSummary[]>(`/conversations?domain=${domain}`)
      .then((list) => {
        setConversations(list);
        setListFailed(false);
      })
      .catch(() => setListFailed(true));
  }, [domain]);

  useEffect(() => refresh(), [refresh]);

  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    if (!requested) {
      setActive(blank());
      return;
    }
    if (active?.id === requested) return;
    setActive(null);
    api<{ domain: DomainId; aiMode: AiMode; messages: StoredMessage[] }>(
      `/conversations/${requested}`,
    )
      .then((c) => {
        if (cancelled) return;
        // The stored domain wins: older links name none, and a URL may name the wrong one.
        if (c.domain !== domain) router.replace(assistantHref(c.domain, requested));
        else setActive({ id: requested, messages: toUiMessages(c.messages), aiMode: c.aiMode });
      })
      .catch(() => !cancelled && setLoadFailed(true));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only react to URL changes
  }, [requested, attempt]);

  const open = (id: string | null) => {
    setHistoryOpen(false);
    if (id === null) {
      router.push(assistantHref(domain));
      setActive(blank());
    } else router.push(assistantHref(domain, id));
  };

  // Another payer or model: nothing of the current conversation goes with it.
  const { context } = useAi();
  const seen = useRef(context);
  useEffect(() => {
    if (seen.current === context) return;
    seen.current = context;
    open(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only react to a change of the mode
  }, [context]);

  const remove = async ({ id }: ConversationSummary) => {
    setRemoveState('busy');
    try {
      await api(`/conversations/${id}`, { method: 'DELETE' });
    } catch {
      setRemoveState('failed');
      return;
    }
    setRemoving(null);
    if (active?.id === id) open(null);
    refresh();
  };

  const sidebar = (
    <div className="flex h-full flex-col gap-2">
      <Button onClick={() => open(null)} className="justify-start" data-testid="new-chat">
        <MessageSquarePlus aria-hidden />
        {t.assistant.newChat}
      </Button>
      <h2 className="mt-3 px-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {t.assistant.history}
      </h2>
      <div className="-mx-1 flex-1 overflow-y-auto px-1">
        {listFailed && (
          <div role="alert" className="grid justify-items-start gap-2 px-2 pb-2 text-sm">
            <p className="text-destructive">{t.assistant.historyFailed}</p>
            <Button size="sm" variant="outline" onClick={refresh}>
              {t.common.retry}
            </Button>
          </div>
        )}
        {conversations === null ? (
          !listFailed && (
            <div className="grid gap-2">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          )
        ) : conversations.length === 0 ? (
          <p className="px-2 text-sm text-muted-foreground">{t.assistant.noHistory}</p>
        ) : (
          <ul className="grid grid-cols-1 gap-1" data-testid="conversation-list">
            {conversations.map((c) => (
              <li key={c.id} className="group flex items-center">
                <button
                  type="button"
                  onClick={() => open(c.id)}
                  aria-current={active?.id === c.id ? 'true' : undefined}
                  className={cn(
                    'min-w-0 flex-1 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted',
                    active?.id === c.id && 'bg-secondary font-medium',
                  )}
                >
                  <span className="block truncate">{c.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {formatDateTime(c.updatedAt, locale)}
                  </span>
                </button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 opacity-60 group-hover:opacity-100"
                  aria-label={`${t.assistant.deleteChat}: ${c.title}`}
                  onClick={() => {
                    setRemoveState('idle');
                    setRemoving(c);
                  }}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1" data-chat-workspace data-domain={domain}>
      <aside className="hidden w-72 shrink-0 border-r p-3 lg:block">{sidebar}</aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b px-4 py-2">
          <h1 className="min-w-0 truncate text-sm font-semibold">{copy.title}</h1>
          <Badge variant="secondary" className="gap-1" data-testid="chat-domain">
            <Icon className="size-3.5" aria-hidden />
            {t.domains[domain].name}
          </Badge>
          <span className="flex-1" />
          <ModeSwitcher />
          <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
            <SheetTrigger asChild>
              <Button size="sm" variant="outline" className="lg:hidden">
                <History aria-hidden />
                <span className="sr-only sm:not-sr-only">{t.assistant.history}</span>
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-80 p-3">
              <SheetHeader className="p-0">
                <SheetTitle>{copy.title}</SheetTitle>
              </SheetHeader>
              {sidebar}
            </SheetContent>
          </Sheet>
          <Button size="sm" variant="ghost" className="lg:hidden" onClick={() => open(null)}>
            <MessageSquarePlus aria-hidden />
            <span className="sr-only sm:not-sr-only">{t.assistant.newChat}</span>
          </Button>
        </div>
        {active ? (
          <ChatThread
            key={active.id}
            domain={domain}
            conversationId={active.id}
            initialMessages={active.messages}
            storedMode={active.aiMode}
            onNewChat={() => open(null)}
            onTurnFinished={refresh}
          />
        ) : loadFailed ? (
          <div role="alert" className="mx-auto grid max-w-3xl justify-items-start gap-3 p-6">
            <p className="text-sm text-destructive">{t.assistant.loadFailed}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
                {t.common.retry}
              </Button>
              <Button size="sm" variant="outline" onClick={() => open(null)}>
                {t.assistant.newChat}
              </Button>
            </div>
          </div>
        ) : (
          <div className="mx-auto grid w-full max-w-3xl gap-4 p-6">
            <Skeleton className="h-16" />
            <Skeleton className="h-32" />
          </div>
        )}
      </div>
      <Dialog
        open={removing !== null}
        onOpenChange={(next) => !next && removeState !== 'busy' && setRemoving(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.assistant.deleteChat}?</DialogTitle>
            <DialogDescription>{removing?.title}</DialogDescription>
          </DialogHeader>
          {removeState === 'failed' && (
            <p role="alert" className="text-sm text-destructive">
              {t.assistant.deleteFailed}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={removeState === 'busy'}
              onClick={() => setRemoving(null)}
            >
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={removeState === 'busy'}
              onClick={() => removing && void remove(removing)}
              data-testid="confirm-delete-chat"
            >
              {t.assistant.deleteChat}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
