'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { ArrowUp, LoaderCircle, Square } from 'lucide-react';
import type { AiMode, ChatAction, DomainId, StatusStep } from '@careguide/shared';
import { DOMAIN_ICONS } from '@/components/layout/domain-icons';
import { useQuota } from '@/components/ai/mode-switcher';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useAi } from '@/lib/ai-client';
import { sessionFetch } from '@/lib/api';
import { aiErrorCode, chatAi, modeProblem } from '@/lib/ai-mode';
import type { CareMessage, ChatActions } from '@/lib/chat-types';
import { assistantHref } from '@/lib/domain';
import { useI18n } from '@/lib/i18n/client';
import { readSimulateOutage } from '@/lib/settings';
import { MessageView } from './message-view';

interface Props {
  domain: DomainId;
  conversationId: string;
  initialMessages: CareMessage[];
  storedMode: AiMode | null;
  onNewChat: () => void;
  onTurnFinished: () => void;
}

/** Distance from the end, in pixels, within which a reader still counts as following. */
const FOLLOW_DISTANCE = 80;

/** Characters that a model may get in one message. The server has the same limit. */
const MAX_INPUT = 1000;

export function ChatThread({
  domain,
  conversationId,
  initialMessages,
  storedMode,
  onNewChat,
  onTurnFinished,
}: Props) {
  const { t, locale } = useI18n();
  const copy = t.domains[domain].assistant;
  const Icon = DOMAIN_ICONS[domain];
  const [input, setInput] = useState('');
  const [step, setStep] = useState<StatusStep | null>(null);
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const ai = useAi();
  const { mode, status: aiStatus } = ai;
  /** Read when a request is made, so it always carries the mode on the screen. */
  const aiRef = useRef({ mode, status: aiStatus });
  aiRef.current = { mode, status: aiStatus };
  const quota = useQuota(mode);
  const listRef = useRef<HTMLDivElement>(null);
  /** False while the reader has scrolled up: new content must not pull them down. */
  const following = useRef(true);
  /** Where the list was last seen. Scroll events come a frame late, after a fast reply. */
  const lastTop = useRef(0);

  // The API expects { conversationId, locale, text | action }; the chat id is the conversation id.
  const transport = useMemo(
    () =>
      new DefaultChatTransport<CareMessage>({
        api: '/api/chat',
        credentials: 'same-origin',
        fetch: sessionFetch,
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
              // A new id for each press of a button: a repeated message is another turn.
              ai: chatAi(aiRef.current.mode, aiRef.current.status, crypto.randomUUID()),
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
        void ai.refresh();
      },
      onError: () => {
        setStep(null);
        void ai.refresh();
      },
    });

  /** Right after a reload nothing is known about the mode yet, which is not a problem. */
  const loading = mode !== 'demo' && !aiStatus && !ai.failed;
  const problem = loading ? null : modeProblem(mode, aiStatus);
  /** A conversation belongs to the mode that it was held in. */
  const readOnly = storedMode !== null && storedMode !== mode;
  const blocked = readOnly || problem !== null;
  const busy = status === 'submitted' || status === 'streaming';

  // Another payer takes over: do not keep paying for an answer that nobody will read.
  const { context } = ai;
  const started = useRef(context);
  useEffect(() => {
    if (started.current !== context) void stop();
    started.current = context;
  }, [context, stop]);

  // Moves the message list only. `scrollIntoView` would also scroll the document and push
  // the demo notice out of view.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const below = list.scrollHeight - list.scrollTop - list.clientHeight;
    if (lastTop.current - list.scrollTop > FOLLOW_DISTANCE && below > FOLLOW_DISTANCE)
      following.current = false;
    if (following.current) list.scrollTop = list.scrollHeight;
    lastTop.current = list.scrollTop;
  }, [messages, step, status]);

  const follow = () => {
    following.current = true;
    lastTop.current = 0;
  };
  const sendText = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy || blocked || loading) return;
    clearError();
    follow();
    if (messages.length === 0)
      window.history.replaceState(null, '', assistantHref(domain, conversationId));
    void sendMessage({ text: trimmed });
    setInput('');
  };
  const sendAction = (action: ChatAction, label: string) => {
    if (busy || blocked || loading) return;
    clearError();
    follow();
    void sendMessage({ text: label, metadata: { action } });
  };
  const actions: ChatActions = {
    domain,
    conversationId,
    sendText,
    sendAction,
    disabled: busy || blocked,
  };

  const code = error ? aiErrorCode(error.message) : null;
  const errorText = code
    ? t.ai.errors[code]
    : error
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
          lastTop.current = scrollTop;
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
              onRetry={busy || blocked ? undefined : () => void regenerate()}
              retryLabel={mode === 'demo' ? undefined : t.ai.regenerate[mode]}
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
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
              data-testid="chat-error"
            >
              <span>{errorText}</span>
              {code === 'AI_CONVERSATION_MODE' ? (
                <Button size="sm" variant="outline" onClick={onNewChat}>
                  {t.ai.newChat}
                </Button>
              ) : (
                !blocked && (
                  <Button size="sm" variant="outline" onClick={() => void regenerate()}>
                    {mode === 'demo' || (code && code !== 'PROVIDER_UNREACHABLE')
                      ? t.assistant.retry
                      : t.ai.regenerate[mode]}
                  </Button>
                )
              )}
            </div>
          )}
        </div>
      </div>
      <div className="border-t bg-background/95 px-4 py-3">
        {blocked && (
          <div
            role="status"
            data-testid="ai-blocked"
            className="mx-auto mb-3 grid max-w-3xl gap-2 rounded-lg border bg-muted p-3 text-sm"
          >
            <p>{readOnly ? t.ai.readOnly(t.ai.modes[storedMode].name) : t.ai.errors[problem!]}</p>
            <div className="flex flex-wrap gap-2">
              {readOnly && (
                <Button size="sm" variant="outline" onClick={onNewChat}>
                  {t.ai.newChat}
                </Button>
              )}
              {!readOnly && (
                <>
                  <Button size="sm" variant="outline" onClick={() => ai.choose('demo')}>
                    {t.ai.continueDemo}
                  </Button>
                  <Button asChild size="sm" variant="outline">
                    <Link
                      href={
                        mode === 'sponsored' && aiStatus?.byok.enabled
                          ? '/settings#ai-byok'
                          : '/settings#ai'
                      }
                    >
                      {mode === 'sponsored' && aiStatus?.byok.enabled
                        ? t.ai.useOwnKey
                        : t.ai.settingsLink}
                    </Link>
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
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
            maxLength={MAX_INPUT}
            disabled={blocked || loading}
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
              disabled={blocked || loading || !input.trim()}
              aria-label={t.assistant.send}
              data-testid="send-button"
              className="size-11"
            >
              <ArrowUp />
            </Button>
          )}
        </form>
        <p className="mx-auto mt-1 flex max-w-3xl flex-wrap justify-between gap-x-4 text-xs text-muted-foreground">
          <span className="hidden sm:inline">{t.assistant.inputHint}</span>
          <span className="tabular-nums" data-testid="ai-line">
            {[t.ai.modes[mode].name, t.ai.modes[mode].payer, ...quota].join(' · ')}
          </span>
        </p>
      </div>
    </div>
  );
}
