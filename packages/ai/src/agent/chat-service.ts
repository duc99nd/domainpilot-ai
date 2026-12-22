import { randomUUID } from 'node:crypto';
import type { Database, Prisma } from '@careguide/database';
import type { BookingService, DirectoryService, ProviderSearchService } from '@careguide/domain';
import { DomainError } from '@careguide/domain';
import {
  ConversationStateSchema,
  SearchCriteriaSchema,
  type ChatRequest,
  type ConversationState,
  type Locale,
  type ResponseMeta,
  type RetrievalMode,
} from '@careguide/shared';
import type { ChatTurn, LlmProvider } from '../llm/provider.js';
import type { KnowledgeRetriever } from '../rag/retrieval.js';
import { runAgent, type AgentEvent } from './graph.js';
import { clinicAlias, type NluVocabulary } from './nlu.js';
import type { ToolCall, ToolResult } from './tools.js';

export interface ChatServiceConfig {
  maxToolCalls: number;
  maxInputChars: number;
  llmTimeoutMs: number;
  retrievalMode: RetrievalMode;
  topK: number;
}

export interface StoredPart {
  type: string;
  text?: string;
  data?: unknown;
}

const HISTORY_TURNS = 6;
const HISTORY_CHARS = 500;

/**
 * Orchestrates one chat turn: ownership check, persistence, agent run, state
 * update and audit logging. Every query is scoped by the caller's user id, so a
 * conversation id from another session is indistinguishable from a missing one.
 */
export class ChatService {
  private vocabulary: Promise<NluVocabulary> | null = null;

  constructor(
    private readonly db: Database,
    private readonly services: {
      search: ProviderSearchService;
      directory: DirectoryService;
      booking: BookingService;
      retriever: KnowledgeRetriever;
    },
    private readonly provider: LlmProvider,
    private readonly config: ChatServiceConfig,
  ) {}

  get providerInfo() {
    return { provider: this.provider.name, model: this.provider.model, mock: this.provider.isMock };
  }

  private loadVocabulary(): Promise<NluVocabulary> {
    this.vocabulary ??= (async () => {
      const [clinics, providers] = await Promise.all([
        this.db.clinic.findMany({ select: { slug: true, name: true } }),
        this.db.provider.findMany({ select: { id: true, fullName: true } }),
      ]);
      return {
        clinics: clinics.map((c) => ({
          slug: c.slug,
          name: c.name,
          aliases: [clinicAlias(c.name), c.slug.replace(/-/g, ' ')],
        })),
        providers,
      };
    })();
    return this.vocabulary;
  }

  async listConversations(userId: string) {
    return this.db.conversation.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, title: true, createdAt: true, updatedAt: true },
      take: 50,
    });
  }

  async getConversation(userId: string, id: string) {
    const conversation = await this.db.conversation.findFirst({
      where: { id, userId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!conversation) throw new DomainError('NOT_FOUND', 'Conversation not found');
    return {
      id: conversation.id,
      title: conversation.title,
      messages: conversation.messages.map((m) => ({
        id: m.id,
        role: m.role,
        parts: m.parts,
        meta: m.meta,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }

  async deleteConversation(userId: string, id: string): Promise<void> {
    const deleted = await this.db.conversation.deleteMany({ where: { id, userId } });
    if (deleted.count === 0) throw new DomainError('NOT_FOUND', 'Conversation not found');
  }

  /** Run a turn. `emit` receives streaming events; the returned parts are what was persisted. */
  async runTurn(
    userId: string,
    request: ChatRequest,
    emit: (event: AgentEvent) => void,
    options: { signal?: AbortSignal; simulateOutage?: boolean; now?: Date } = {},
  ): Promise<{ messageId: string; meta: ResponseMeta }> {
    const started = performance.now();
    const now = options.now ?? new Date();
    const conversation = await this.ensureConversation(userId, request);
    const state = ConversationStateSchema.parse(conversation.state ?? {});
    const history = await this.history(conversation.id);

    await this.db.message.create({
      data: {
        id: randomUUID(),
        conversationId: conversation.id,
        role: 'user',
        parts: request.text
          ? [{ type: 'text', text: request.text }]
          : [{ type: 'data-action', data: request.action }],
      },
    });

    const parts: StoredPart[] = [];
    const record = (event: AgentEvent) => {
      if (event.type === 'card')
        parts.push({ type: `data-${event.card.type}`, data: event.card.data });
      if (event.type === 'citations') parts.push({ type: 'data-citations', data: event.citations });
      if (event.type === 'notice')
        parts.push({ type: 'data-notice', data: { kind: event.kind, message: event.message } });
      emit(event);
    };

    const toolNames: string[] = [];
    const outcome = await runAgent(
      { text: request.text, action: request.action, locale: request.locale, history, state },
      {
        provider: this.provider,
        tools: {
          userId,
          conversationId: conversation.id,
          now,
          search: this.services.search,
          directory: this.services.directory,
          booking: this.services.booking,
          retriever: this.services.retriever,
          retrievalMode: this.config.retrievalMode,
          topK: this.config.topK,
        },
        vocabulary: await this.loadVocabulary(),
        maxToolCalls: this.config.maxToolCalls,
        maxInputChars: this.config.maxInputChars,
        llmTimeoutMs: this.config.llmTimeoutMs,
        retrievalMode: this.config.retrievalMode,
        simulateOutage: options.simulateOutage,
        emit: record,
        signal: options.signal,
        onToolResult: async (call, result) => {
          toolNames.push(call.name);
          await this.audit(userId, conversation.id, call, result);
        },
      },
    );

    const retrievalResult = outcome.results.find((r) => r.ok && r.name === 'searchKnowledgeBase');
    const meta: ResponseMeta = {
      provider: outcome.degraded ? `${this.provider.name}→rules` : this.provider.name,
      model: this.provider.model,
      mock: this.provider.isMock || outcome.degraded,
      retrievalMode:
        retrievalResult && retrievalResult.ok
          ? (retrievalResult.raw as { description: string }).description
          : null,
      intent: outcome.intent,
      latencyMs: Math.round(performance.now() - started),
      timeToFirstTokenMs: outcome.timeToFirstTokenMs,
      inputTokens: outcome.usage.inputTokens,
      outputTokens: outcome.usage.outputTokens,
      toolCalls: toolNames,
      degraded: outcome.degraded,
      execution: outcome.execution,
    };

    const messageId = randomUUID();
    await this.db.$transaction([
      this.db.message.create({
        data: {
          id: messageId,
          conversationId: conversation.id,
          role: 'assistant',
          parts: [
            ...parts.map(stripSecrets),
            { type: 'text', text: outcome.answer },
          ] as unknown as Prisma.InputJsonValue,
          meta: meta as unknown as Prisma.InputJsonValue,
        },
      }),
      this.db.conversation.update({
        where: { id: conversation.id },
        data: {
          state: nextState(
            state,
            outcome.results,
            outcome.intent,
            outcome.language,
          ) as unknown as Prisma.InputJsonValue,
        },
      }),
    ]);
    return { messageId, meta };
  }

  private async ensureConversation(userId: string, request: ChatRequest) {
    const existing = await this.db.conversation.findUnique({
      where: { id: request.conversationId },
    });
    if (existing) {
      if (existing.userId !== userId) throw new DomainError('NOT_FOUND', 'Conversation not found');
      return existing;
    }
    const title = (
      request.text ?? (request.locale === 'vi' ? 'Cuộc trò chuyện mới' : 'New conversation')
    ).slice(0, 60);
    return this.db.conversation.create({
      data: {
        id: request.conversationId,
        userId,
        title,
        state: ConversationStateSchema.parse({ locale: request.locale }),
      },
    });
  }

  /** Recent text-only turns for the planner, bounded in count and length. */
  private async history(conversationId: string): Promise<ChatTurn[]> {
    const messages = await this.db.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'desc' },
      take: HISTORY_TURNS * 2,
    });
    return messages
      .reverse()
      .map((m) => {
        const text = (m.parts as unknown as StoredPart[])
          .filter((p) => p.type === 'text')
          .map((p) => p.text ?? '')
          .join(' ');
        return { role: m.role, content: text.slice(0, HISTORY_CHARS) };
      })
      .filter((t) => t.content.length > 0);
  }

  /** Audit log with redacted input: free text is reduced to its length. */
  private async audit(
    userId: string,
    conversationId: string,
    call: ToolCall,
    result: ToolResult,
  ): Promise<void> {
    await this.db.toolExecution.create({
      data: {
        id: randomUUID(),
        userId,
        conversationId,
        toolName: call.name,
        status: result.ok ? 'ok' : 'error',
        input: redactToolInput(call) as Prisma.InputJsonValue,
        resultCount: result.ok ? resultCount(result) : null,
        errorCode: result.ok ? null : result.errorCode,
        durationMs: result.durationMs,
      },
    });
  }
}

export function redactToolInput(call: ToolCall): Record<string, unknown> {
  const args = (call.args ?? {}) as Record<string, unknown>;
  const redacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === 'query' || key === 'question' || key === 'nameQuery')
      redacted[key] = `[redacted:${String(value).length} chars]`;
    else if (key === 'suggestions')
      redacted[key] = `[${Array.isArray(value) ? value.length : 0} items]`;
    else redacted[key] = value;
  }
  return redacted;
}

function resultCount(result: Extract<ToolResult, { ok: true }>): number | null {
  if (result.name === 'searchKnowledgeBase') return result.chunks.length;
  if (result.providerIds.length) return result.providerIds.length;
  return Array.isArray(result.raw) ? result.raw.length : null;
}

/** Remove single-use confirmation tokens before a part is stored. */
export function stripSecrets(part: StoredPart): StoredPart {
  if (part.type === 'data-confirmation' && part.data && typeof part.data === 'object') {
    return { ...part, data: { ...(part.data as Record<string, unknown>), token: null } };
  }
  return part;
}

export function nextState(
  state: ConversationState,
  results: ToolResult[],
  intent: ConversationState['lastIntent'],
  locale: Locale,
): ConversationState {
  const next: ConversationState = {
    ...state,
    locale,
    lastIntent: intent,
    turnCount: state.turnCount + 1,
  };
  const search = [...results].reverse().find((r) => r.ok && r.name === 'searchProviders');
  if (search && search.ok) {
    const criteria = SearchCriteriaSchema.safeParse((search.raw as { criteria: unknown }).criteria);
    next.lastCriteria = criteria.success ? criteria.data : null;
    next.lastProviderIds = search.providerIds.slice(0, 20);
  } else {
    const compared = results.find((r) => r.ok && r.name === 'compareProviders');
    if (compared && compared.ok) next.lastProviderIds = compared.providerIds;
  }
  return ConversationStateSchema.parse(next);
}
