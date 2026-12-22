'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { ArrowUp, LoaderCircle, Square } from 'lucide-react';
import type { ChatAction, DomainId, StatusStep } from '@careguide/shared';
import { DOMAIN_ICONS } from '@/components/layout/domain-icons';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { CareMessage, ChatActions } from '@/lib/chat-types';
import { assistantHref } from '@/lib/domain';
import { useI18n } from '@/lib/i18n/client';
import { readSimulateOutage } from '@/lib/settings';
import { MessageView } from './message-view';

interface Props {
  domain: DomainId;
  conversationId: string;
  initialMessages: CareMessage[];
  onTurnFinished: () => void;
}

/** Distance from the end, in pixels, within which a reader still counts as following. */
const FOLLOW_DISTANCE = 80;

export function ChatThread({ domain, conversationId, initialMessages, onTurnFinished }: Props) {
  const { t, locale } = useI18n();
  const copy = t.domains[domain].assistant;
  const Icon = DOMAIN_ICONS[domain];
  const [input, setInput] = useState('');
  const [step, setStep] = useState<StatusStep | null>(null);
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const listRef = useRef<HTMLDivElement>(null);
  /** False while the reader has scrolled up: new content must not pull them down. */
  const following = useRef(true);

  // The API expects { conversationId, locale, text | action }; the chat id is the conversation id.
  const transport = useMemo(
    () =>
      new DefaultChatTransport<CareMessage>({
        api: '/api/chat',
        credentials: 'same-origin',
        prepareSendMessagesRequest: ({ id, messages }) => {
          const last = messages.at(-1);
          const action = last?.metadata?.action;
          const text = last?.parts
            .filter((p) => p.type === 'text')
            .map((p) => p.text)
            .join('');
          return {
            body: {
              conversationId: id,
              domain,
              locale: localeRef.current,
              ...(action ? { action } : { text }),
              ...(readSimulateOutage() ? { simulateOutage: true } : {}),
            },
          };
        },
      }),
    [domain],
  );

  const { messages, sendMessage, status, stop, regenerate, error, clearError } =
    useChat<CareMessage>({
      id: conversationId,
      messages: initialMessages,
      transport,
      onData: (part) => {
        if (part.type === 'data-status') setStep(part.data.step);
      },
      onFinish: () => {
        setStep(null);
        onTurnFinished();
      },
      onError: () => setStep(null),
    });

  const busy = status === 'submitted' || status === 'streaming';

  // Moves the message list only. `scrollIntoView` would also scroll the document and push
  // the demo notice out of view.
  useEffect(() => {
    const list = listRef.current;
    if (list && following.current) list.scrollTop = list.scrollHeight;
  }, [messages, step, status]);

  const sendText = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    clearError();
    following.current = true;
    if (messages.length === 0)
      window.history.replaceState(null, '', assistantHref(domain, conversationId));
    void sendMessage({ text: trimmed });
    setInput('');
  };
  const sendAction = (action: ChatAction, label: string) => {
    if (busy) return;
    clearError();
    following.current = true;
    void sendMessage({ text: label, metadata: { action } });
  };
  const actions: ChatActions = { domain, conversationId, sendText, sendAction, disabled: busy };

  const errorText = error
    ? /429|Too Many|RATE_LIMITED/i.test(error.message)
      ? t.assistant.rateLimited
      : t.assistant.error
    : null;
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={listRef}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
        aria-live="polite"
        aria-busy={busy}
        data-testid="message-list"
        data-message-list
        onScroll={(e) => {
          const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
          following.current = scrollHeight - scrollTop - clientHeight < FOLLOW_DISTANCE;
        }}
      >
        <div className="mx-auto grid max-w-3xl gap-6 px-4 py-6">
          {messages.length === 0 && (
            <div
              className="grid justify-items-center gap-4 py-10 text-center"
              data-testid="chat-empty"
            >
              <Icon className="size-10 text-primary" aria-hidden />
              <div>
                <h2 className="text-xl font-semibold">{copy.emptyTitle}</h2>
                <p className="mt-1 max-w-md text-sm text-muted-foreground">{copy.emptyBody}</p>
              </div>
              <div className="flex max-w-xl flex-wrap justify-center gap-2">
                {copy.suggestions.map((s) => (
                  <Button
                    key={s}
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => sendText(s)}
                  >
                    {s}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <MessageView
              key={m.id}
              message={m}
              actions={actions}
              isLast={m.id === lastAssistant?.id && i === messages.length - 1}
              streaming={busy && i === messages.length - 1}
              onRetry={busy ? undefined : () => void regenerate()}
            />
          ))}
          {busy && (
            <p
              className="flex items-center gap-2 pl-7 text-sm text-muted-foreground"
              role="status"
              data-testid="chat-status"
            >
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
              {step ? t.assistant.status[step] : t.assistant.status.understanding}
            </p>
          )}
          {errorText && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
              data-testid="chat-error"
            >
              <span>{errorText}</span>
              <Button size="sm" variant="outline" onClick={() => void regenerate()}>
                {t.assistant.retry}
              </Button>
            </div>
          )}
        </div>
      </div>
      <div className="border-t bg-background/95 px-4 py-3">
        <form
          className="mx-auto flex max-w-3xl items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            sendText(input);
          }}
        >
          <label htmlFor="chat-input" className="sr-only">
            {copy.placeholder}
          </label>
          <Textarea
            id="chat-input"
            data-testid="chat-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                sendText(input);
              }
            }}
            placeholder={copy.placeholder}
            maxLength={2000}
            rows={1}
            className="max-h-40 min-h-11 resize-none"
          />
          {busy ? (
            <Button
              type="button"
              size="icon"
              variant="secondary"
              onClick={() => void stop()}
              aria-label={t.assistant.stop}
              data-testid="stop-button"
              className="size-11"
            >
              <Square className="fill-current" />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon"
              disabled={!input.trim()}
              aria-label={t.assistant.send}
              data-testid="send-button"
              className="size-11"
            >
              <ArrowUp />
            </Button>
          )}
        </form>
        <p className="mx-auto mt-1 hidden max-w-3xl text-xs text-muted-foreground sm:block">
          {t.assistant.inputHint}
        </p>
      </div>
    </div>
  );
}
