'use client';

import { useState } from 'react';
import { Bot, Check, Copy, RotateCcw, User } from 'lucide-react';
import type { Citation } from '@careguide/shared';
import { CitationsList } from '@/components/cards/citations-list';
import { ComparisonCard } from '@/components/cards/comparison-card';
import { ConfirmationCard, ConfirmationResult } from '@/components/cards/confirmation-card';
import { ReturnCard, ReturnResultCard } from '@/components/cards/return-card';
import {
  ChatOrder,
  OrdersCard,
  ProductComparisonCard,
  ProductsCard,
  StockCard,
} from '@/components/cards/store-cards';
import { Notice } from '@/components/cards/notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { CareMessage, ChatActions } from '@/lib/chat-types';
import { turnSource } from '@/lib/turn-source';
import { useI18n } from '@/lib/i18n/client';
import { cn } from '@/lib/utils';
import {
  AppointmentsCard,
  ClinicsCard,
  ProviderBrief,
  ProvidersCard,
  SlotsCard,
} from './chat-cards';
import { RichText } from './rich-text';

interface Props {
  message: CareMessage;
  actions: ChatActions;
  isLast: boolean;
  streaming: boolean;
  onRetry?: () => void;
  /** Says what another answer costs, when it costs something. */
  retryLabel?: string;
}

export function MessageView({ message, actions, isLast, streaming, onRetry, retryLabel }: Props) {
  const { t } = useI18n();
  const text = message.parts
    .filter((p) => p.type === 'text')
    .map((p) => p.text)
    .join('');

  if (message.role === 'user') {
    const action = message.parts.find((p) => p.type === 'data-action');
    const label =
      text || (action?.type === 'data-action' ? t.assistant.actionLabels[action.data.type] : '');
    return (
      <div className="flex justify-end gap-2" data-testid="user-message">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-primary px-4 py-2 text-primary-foreground">
          {label}
        </div>
        <span className="sr-only">{t.assistant.you}</span>
        <User className="mt-2 size-5 shrink-0 text-muted-foreground" aria-hidden />
      </div>
    );
  }

  const citations = message.parts.flatMap((p) =>
    p.type === 'data-citations' ? (p.data as Citation[]) : [],
  );
  const prefix = `cite-${message.id}`;
  const meta = message.metadata;
  const suggestions = message.parts.find((p) => p.type === 'data-suggestions');

  return (
    <div className="flex gap-2" data-testid="assistant-message">
      <Bot className="mt-1 size-5 shrink-0 text-primary" aria-hidden />
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-3">
        <span className="sr-only">{t.domains[actions.domain].assistant.bot}</span>
        {message.parts.map((part, i) => {
          const key = `${part.type}-${i}`;
          switch (part.type) {
            case 'data-notice':
              return <Notice key={key} data={part.data} />;
            case 'data-providers':
              return <ProvidersCard key={key} data={part.data} actions={actions} />;
            case 'data-slots':
              return <SlotsCard key={key} data={part.data} actions={actions} />;
            case 'data-comparison':
              return <ComparisonCard key={key} data={part.data} />;
            case 'data-confirmation':
              return <ConfirmationCard key={key} summary={part.data} />;
            case 'data-appointment':
              return <ConfirmationResult key={key} result={part.data} />;
            case 'data-appointments':
              return <AppointmentsCard key={key} data={part.data} actions={actions} />;
            case 'data-provider':
              return <ProviderBrief key={key} data={part.data} actions={actions} />;
            case 'data-clinics':
              return <ClinicsCard key={key} data={part.data} />;
            case 'data-products':
              return <ProductsCard key={key} data={part.data} actions={actions} />;
            case 'data-product_comparison':
              return <ProductComparisonCard key={key} data={part.data} />;
            case 'data-stock':
              return <StockCard key={key} data={part.data} />;
            case 'data-orders':
              return <OrdersCard key={key} data={part.data} actions={actions} />;
            case 'data-order':
              return <ChatOrder key={key} order={part.data} actions={actions} />;
            case 'data-return':
              return <ReturnCard key={key} summary={part.data} />;
            case 'data-return_result':
              return <ReturnResultCard key={key} result={part.data} />;
            default:
              return null;
          }
        })}
        {text && (
          <div
            className="rounded-2xl rounded-tl-sm bg-card px-4 py-3 shadow-xs ring-1 ring-border"
            data-testid="assistant-text"
          >
            <RichText
              text={text}
              citationPrefix={prefix}
              citations={citations.map((c) => c.index)}
            />
          </div>
        )}
        <CitationsList citations={citations} anchorPrefix={prefix} domain={actions.domain} />
        {suggestions?.type === 'data-suggestions' && !streaming && (
          <div className="flex flex-wrap gap-2" aria-label={t.cards.suggestions}>
            {suggestions.data.items.map((s) => (
              <Button
                key={s}
                size="sm"
                variant="outline"
                className="rounded-full"
                disabled={actions.disabled}
                onClick={() => actions.sendText?.(s)}
              >
                {s}
              </Button>
            ))}
          </div>
        )}
        {!streaming && meta?.provider !== 'system' && (meta?.provider || text) && (
          <MessageFooter
            text={text}
            message={message}
            isLast={isLast}
            onRetry={onRetry}
            retryLabel={retryLabel}
          />
        )}
      </div>
    </div>
  );
}

function MessageFooter({
  text,
  message,
  isLast,
  onRetry,
  retryLabel,
}: {
  text: string;
  message: CareMessage;
  isLast: boolean;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const meta = message.metadata;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {meta && <SourceBadge meta={meta} />}
      {meta?.latencyMs !== undefined && (
        <span>
          {t.assistant.meta.latency} {Math.round(meta.latencyMs)} ms
          {meta.timeToFirstTokenMs != null &&
            ` · ${t.assistant.meta.ttft} ${Math.round(meta.timeToFirstTokenMs)} ms`}
          {meta.toolCalls &&
            meta.toolCalls.length > 0 &&
            ` · ${t.assistant.meta.tools}: ${meta.toolCalls.join(', ')}`}
          {(meta.inputTokens != null || meta.outputTokens != null) &&
            ` · ${t.assistant.meta.tokens} ${meta.inputTokens ?? '?'}/${meta.outputTokens ?? '?'}`}
        </span>
      )}
      {meta?.ai && meta.ai.mode !== 'demo' && (
        <span data-testid="turn-cost">
          {[
            t.ai.turn.payer[meta.ai.payer],
            t.ai.turn.calls(meta.ai.calls),
            ...(meta.ai.calls > 0
              ? [
                  meta.ai.costUsd === null
                    ? t.ai.turn.unknownCost
                    : t.ai.turn.cost(meta.ai.costUsd),
                  ...(meta.inputTokens == null && meta.outputTokens == null
                    ? [t.ai.turn.unknownTokens]
                    : []),
                ]
              : []),
          ].join(' · ')}
        </span>
      )}
      <span className={cn('ml-auto flex gap-1')}>
        {text && (
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={copied ? t.common.copied : t.common.copy}
            onClick={() => {
              void navigator.clipboard?.writeText(text).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        )}
        {isLast && onRetry && (
          <Button
            size={retryLabel ? 'sm' : 'icon'}
            variant="ghost"
            className={retryLabel ? 'h-7 text-xs' : 'size-7'}
            aria-label={retryLabel ?? t.assistant.retry}
            onClick={onRetry}
            data-testid="retry-button"
          >
            <RotateCcw />
            {retryLabel}
          </Button>
        )}
      </span>
    </div>
  );
}

/** Who produced a turn, from what the server recorded rather than from its configuration. */
function SourceBadge({ meta }: { meta: NonNullable<CareMessage['metadata']> }) {
  const { t } = useI18n();
  const source = turnSource(meta);
  const { label, hint } = t.assistant.source[source];
  const usesModel = source === 'llm' || source === 'mixed';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          tabIndex={0}
          data-testid="source-badge"
          data-source={source}
          className={cn(
            source === 'fallback' &&
              'border-warning-foreground/30 bg-warning text-warning-foreground',
          )}
        >
          {label}
          {usesModel && meta.model ? ` · ${meta.model}` : ''}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}
