'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { History, MessageSquarePlus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import type { CareMessage } from '@/lib/chat-types';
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

export function AssistantWorkspace() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const params = useSearchParams();
  const requested = params.get('c');
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [active, setActive] = useState<{ id: string; messages: CareMessage[] } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const refresh = useCallback(() => {
    api<ConversationSummary[]>('/conversations')
      .then(setConversations)
      .catch(() => setConversations([]));
  }, []);

  useEffect(() => refresh(), [refresh]);

  useEffect(() => {
    let cancelled = false;
    if (!requested) {
      setActive({ id: crypto.randomUUID(), messages: [] });
      return;
    }
    if (active?.id === requested) return;
    api<{ messages: StoredMessage[] }>(`/conversations/${requested}`)
      .then((c) => !cancelled && setActive({ id: requested, messages: toUiMessages(c.messages) }))
      .catch(() => !cancelled && setActive({ id: crypto.randomUUID(), messages: [] }));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only react to URL changes
  }, [requested]);

  const open = (id: string | null) => {
    setHistoryOpen(false);
    if (id === null) {
      router.push('/assistant');
      setActive({ id: crypto.randomUUID(), messages: [] });
    } else router.push(`/assistant?c=${id}`);
  };

  const remove = async (id: string) => {
    await api(`/conversations/${id}`, { method: 'DELETE' }).catch(() => undefined);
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
        {conversations === null ? (
          <div className="grid gap-2">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        ) : conversations.length === 0 ? (
          <p className="px-2 text-sm text-muted-foreground">{t.assistant.noHistory}</p>
        ) : (
          <ul className="grid gap-1" data-testid="conversation-list">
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
                  onClick={() => void remove(c.id)}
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
    <div className="flex h-[calc(100dvh-7.5rem)] min-h-[28rem]">
      <aside className="hidden w-72 shrink-0 border-r p-3 lg:block">{sidebar}</aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b px-4 py-2 lg:hidden">
          <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
            <SheetTrigger asChild>
              <Button size="sm" variant="outline">
                <History aria-hidden />
                {t.assistant.history}
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-80 p-3">
              <SheetHeader className="p-0">
                <SheetTitle>{t.assistant.title}</SheetTitle>
              </SheetHeader>
              {sidebar}
            </SheetContent>
          </Sheet>
          <Button size="sm" variant="ghost" onClick={() => open(null)}>
            <MessageSquarePlus aria-hidden />
            {t.assistant.newChat}
          </Button>
        </div>
        {active ? (
          <ChatThread
            key={active.id}
            conversationId={active.id}
            initialMessages={active.messages}
            onTurnFinished={refresh}
          />
        ) : (
          <div className="mx-auto grid w-full max-w-3xl gap-4 p-6">
            <Skeleton className="h-16" />
            <Skeleton className="h-32" />
          </div>
        )}
      </div>
    </div>
  );
}
