import { randomUUID } from 'node:crypto';
import type { Database, Prisma } from '@careguide/database';
import { DomainError } from '@careguide/domain';
import {
  type ChatRequest,
  type DomainId,
  type ResponseMeta,
  type RetrievalMode,
} from '@careguide/shared';
import type { ChatTurn, LlmProvider } from '../llm/provider.js';
import type { KnowledgeRetriever } from '../rag/retrieval.js';
import { KNOWLEDGE_TOOL } from './common-tools.js';
import type { DomainModule, DomainRegistry, ToolCall, ToolResult } from './domain.js';
import { runAgent, type AgentEvent } from './graph.js';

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
 *
 * The domain is stored with the conversation when it is created. From then on the
 * stored value decides which tools, documents and rules apply, whatever the client sends.
 */
export class ChatService {
  constructor(
    private readonly db: Database,
    private readonly domains: DomainRegistry,
    private readonly retriever: Pick<KnowledgeRetriever, 'retrieve'>,
    private readonly provider: LlmProvider,
    private readonly config: ChatServiceConfig,
  ) {}

  get providerInfo() {
    return { provider: this.provider.name, model: this.provider.model, mock: this.provider.isMock };
  }

  async listConversations(userId: string, domain: DomainId) {
    return this.db.conversation.findMany({
      where: { userId, domain },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, domain: true, title: true, createdAt: true, updatedAt: true },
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
      domain: conversation.domain as DomainId,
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
    const { conversation, domain } = await this.openConversation(userId, request);
    const state = domain.parseState(conversation.state);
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
        domain,
        tools: {
          userId,
          conversationId: conversation.id,
          now,
          retriever: this.retriever,
          retrievalMode: this.config.retrievalMode,
          topK: this.config.topK,
        },
        maxToolCalls: this.config.maxToolCalls,
        maxInputChars: this.config.maxInputChars,
        llmTimeoutMs: this.config.llmTimeoutMs,
        retrievalMode: this.config.retrievalMode,
        simulateOutage: options.simulateOutage,
        emit: record,
        signal: options.signal,
        onToolResult: async (call, result) => {
          toolNames.push(call.name);
          await this.audit(userId, conversation.id, domain.id, call, result);
        },
      },
    );

    const retrievalResult = outcome.results.find((r) => r.ok && r.name === KNOWLEDGE_TOOL);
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
        data: { state: outcome.nextState as unknown as Prisma.InputJsonValue },
      }),
    ]);
    return { messageId, meta };
  }

  /** Load or create the conversation, and check that the request fits its domain. */
  private async openConversation(userId: string, request: ChatRequest) {
    const existing = await this.db.conversation.findUnique({
      where: { id: request.conversationId },
    });
    if (existing && existing.userId !== userId)
      throw new DomainError('NOT_FOUND', 'Conversation not found');
    if (existing && request.domain && request.domain !== existing.domain)
      throw new DomainError(
        'DOMAIN_MISMATCH',
        'This conversation belongs to another assistant. Start a new conversation instead.',
      );
    const domain: DomainModule = this.domains.get(
      existing?.domain ?? request.domain ?? 'healthcare',
    );
    // Checked before anything is stored: a replayed button of the other domain leaves no trace.
    if (request.action && !domain.actions.has(request.action.type))
      throw new DomainError('ACTION_NOT_ALLOWED', 'This action is not part of the conversation');
    if (existing) return { conversation: existing, domain };
    const title = (
      request.text ?? (request.locale === 'vi' ? 'Cuộc trò chuyện mới' : 'New conversation')
    ).slice(0, 60);
    const conversation = await this.db.conversation.create({
      data: {
        id: request.conversationId,
        userId,
        domain: domain.id,
        title,
        state: domain.initialState(request.locale) as unknown as Prisma.InputJsonValue,
      },
    });
    return { conversation, domain };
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
    domain: DomainId,
    call: ToolCall,
    result: ToolResult,
  ): Promise<void> {
    await this.db.toolExecution.create({
      data: {
        id: randomUUID(),
        userId,
        conversationId,
        domain,
        // The name comes from the model: it may be anything, of any length.
        toolName: call.name.slice(0, 60),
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
  if (result.entityIds.length) return result.entityIds.length;
  return Array.isArray(result.raw) ? result.raw.length : null;
}

/** Remove single-use confirmation tokens before a part is stored. */
export function stripSecrets(part: StoredPart): StoredPart {
  if (part.data && typeof part.data === 'object' && 'token' in part.data) {
    return { ...part, data: { ...part.data, token: null } };
  }
  return part;
}
