import type { z } from 'zod';
import type {
  ChatAction,
  DomainId,
  Intent,
  Locale,
  RetrievalMode,
  StatusStep,
} from '@careguide/shared';
import { DomainError } from '@careguide/domain';
import type { KnowledgeRetriever, RetrievedChunk } from '../rag/retrieval.js';

/**
 * What a first-party assistant domain must provide. The graph, streaming,
 * persistence, budgets, evidence gate and confirmation rules are shared; every
 * fact about a business lives behind this interface.
 *
 * Domains are compiled in and registered at startup. Nothing here is loaded from
 * a request, a document or a model reply.
 */

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

/** A UI data part, streamed to the client as `data-<type>`. */
export interface CardPart {
  type: string;
  data: unknown;
}

export interface ToolContext {
  domain: DomainId;
  userId: string;
  conversationId: string;
  locale: Locale;
  now: Date;
  retriever: Pick<KnowledgeRetriever, 'retrieve'>;
  retrievalMode: RetrievalMode;
  topK: number;
  /** Record ids the user has been shown in this conversation (trusted set). */
  knownIds: Set<string>;
}

export interface ToolOutput {
  raw: unknown;
  /** Compact JSON handed back to the model. */
  modelOutput: unknown;
  cards?: CardPart[];
  /** Ids of the records this result shows, in display order. */
  entityIds?: string[];
  chunks?: RetrievedChunk[];
}

export type ToolResult =
  | {
      callId: string;
      name: string;
      ok: true;
      modelOutput: unknown;
      cards: CardPart[];
      entityIds: string[];
      chunks: RetrievedChunk[];
      raw: unknown;
      durationMs: number;
    }
  | {
      callId: string;
      name: string;
      ok: false;
      errorCode: string;
      message: string;
      durationMs: number;
    };

export interface ToolDefinition<Input extends z.ZodType = z.ZodType> {
  description: string;
  input: Input;
  /**
   * There is deliberately no "write": an action that changes data is a REST endpoint
   * that needs a single-use token and an explicit click, never a tool.
   */
  effect: 'read' | 'prepare';
  /** Progress label shown while the tool runs. */
  status: StatusStep;
  /**
   * Arguments that the audit log may keep: fixed choices, numbers, dates and ids of the
   * catalog. Never free text, and never a reference to a booking or an order.
   */
  logged?: ReadonlyArray<Input extends z.ZodType<infer Value> ? keyof Value & string : string>;
  /** The reply is always a template, even with a real model (transactional results). */
  templated?: boolean;
  /** Returns the facts a user asks about, as opposed to a list of options. */
  lookup?: boolean;
  execute(input: z.infer<Input>, ctx: ToolContext): Promise<ToolOutput>;
}

export type ToolCatalog = Readonly<Record<string, ToolDefinition>>;

/** Keeps the input type of `execute` in sync with the Zod schema of the tool. */
export function defineTool<Input extends z.ZodType>(tool: ToolDefinition<Input>): ToolDefinition {
  return tool as unknown as ToolDefinition;
}

/** An expected failure of a tool, reported to the planner by its code. */
export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type Localized<T = string> = Readonly<Record<Locale, T>>;

/** Fixed replies of the shared workflow, worded by the domain. */
export interface DomainMessages {
  greeting: Localized;
  outOfScope: Localized;
  injection: Localized;
  noEvidence: Localized;
  suggestions: Localized<readonly string[]>;
}

/** A request that is answered before any model or tool runs. */
export interface Refusal {
  intent: 'emergency' | 'medical_advice';
  notice: { kind: 'emergency' | 'scope'; message: Localized };
  answer: Localized;
  /** Offer example questions next to the refusal. */
  suggest: boolean;
}

/** Fields of a conversation state that the shared service reads. */
export interface DomainState {
  locale: Locale;
  lastIntent: Intent | null;
  turnCount: number;
}

export interface RulePlan {
  intent: Intent;
  calls: ToolCall[];
}

export interface TurnInput {
  state: DomainState;
  now: Date;
  locale: Locale;
}

/** One turn of a conversation, with the domain's vocabulary and state loaded. */
export interface DomainTurn {
  /** Record ids from earlier turns that tools may refer to. */
  knownIds: readonly string[];
  /** Names of real records. A reply without evidence may not introduce one. */
  names: readonly string[];
  detectLanguage(text: string): Locale;
  /** Rule-based understanding: the mock provider, and the fallback of a real one. */
  plan(text: string): RulePlan;
  /** Map a button click to tool calls; null when the action is not part of this domain. */
  planAction(action: ChatAction): ToolCall[] | null;
  plannerPrompt(): string;
  answerPrompt(language: Locale): string;
  /** Reply without a language model, from tool results and accepted passages. */
  compose(
    question: string,
    results: ToolResult[],
    evidence: RetrievedChunk[],
    language: Locale,
  ): string;
  /** Label for a turn that a model or a button planned. */
  inferIntent(results: ToolResult[], action?: ChatAction): Intent | null;
  nextState(results: ToolResult[], intent: Intent | null, language: Locale): DomainState;
}

export interface DomainModule {
  readonly id: DomainId;
  /** The only tools a model can see and the server will execute in this domain. */
  readonly tools: ToolCatalog;
  /** The only cards this domain may send to a browser, with the schema of their data. */
  readonly cards: Readonly<Record<string, z.ZodType>>;
  /** Button actions this domain accepts. */
  readonly actions: ReadonlySet<ChatAction['type']>;
  readonly messages: DomainMessages;
  /** Tool errors a model may fix by planning again. */
  readonly repairableErrors: ReadonlySet<string>;
  /** Runs before any model or tool. */
  refuse(text: string): Refusal | null;
  parseState(stored: unknown): DomainState;
  initialState(locale: Locale): DomainState;
  beginTurn(input: TurnInput): Promise<DomainTurn>;
}

/** The domains compiled into this server. Unknown ids fail instead of falling back. */
export class DomainRegistry {
  private readonly modules: ReadonlyMap<string, DomainModule>;

  constructor(modules: readonly DomainModule[]) {
    this.modules = new Map(modules.map((m) => [m.id, m]));
    if (this.modules.size !== modules.length) throw new Error('Duplicate assistant domain');
  }

  get ids(): string[] {
    return [...this.modules.keys()];
  }

  get(id: string): DomainModule {
    const module = this.modules.get(id);
    if (!module) throw new DomainError('UNKNOWN_DOMAIN', 'This assistant domain is not available');
    return module;
  }
}
