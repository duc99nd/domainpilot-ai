import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages';
import type { StructuredToolInterface } from '@langchain/core/tools';
import {
  gatewayFetch,
  parseGatewayUrl,
  type GatewayProtocol,
  type ReasoningEffort,
} from './gateway.js';

export type LlmProviderName = 'mock' | 'openai' | 'gemini' | 'openai-compatible';

export interface LlmConfig {
  provider: LlmProviderName;
  model?: string;
  timeoutMs: number;
  maxRetries: number;
  maxOutputTokens: number;
  openaiApiKey?: string;
  googleApiKey?: string;
  /** Settings of `openai-compatible`; its model has no default. */
  gateway?: {
    baseUrl?: string;
    apiKey?: string;
    protocol?: GatewayProtocol;
    /** Sent only to models that reason. Left out: the model's own default. */
    reasoningEffort?: ReasoningEffort;
  };
}

export interface Usage {
  inputTokens: number | null;
  outputTokens: number | null;
  /** Why the model stopped, as the provider names it (STOP, MAX_TOKENS, SAFETY, …). */
  finishReason?: string | null;
  /** Part of the input that the provider read from its prompt cache. */
  cachedInputTokens?: number | null;
  /** Part of the output that the model spent on reasoning. */
  reasoningTokens?: number | null;
  /** Model named in the response, which a gateway may choose differently. */
  model?: string | null;
  /** Cost as reported by the provider, in its own unit. Most providers report none. */
  reportedCost?: number | null;
  /** Every number in the provider's own usage report, such as cache writes, by path. */
  raw?: Record<string, number>;
}

export interface PlannedCall {
  id: string;
  name: string;
  args: unknown;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

/** Raised for timeouts, network errors, auth failures and simulated outages. */
export class ProviderUnavailableError extends Error {
  constructor(
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'ProviderUnavailableError';
  }
}

/** The provider answered, but with neither text nor a tool call (blocked, cut off or malformed). */
export class EmptyReplyError extends ProviderUnavailableError {
  constructor(
    provider: string,
    readonly usage: Usage,
  ) {
    super(`${provider} returned an empty reply (${usage.finishReason ?? 'no reason given'})`);
    this.name = 'EmptyReplyError';
  }
}

export interface LlmProvider {
  /** A name of `LLM_PROVIDER`, or of the catalog for a provider paid per turn. */
  readonly name: string;
  readonly model: string;
  /** True for the deterministic provider: no language model is involved. */
  readonly isMock: boolean;
  /** Ask the model which tools to call. */
  plan(input: {
    system: string;
    history: ChatTurn[];
    user: string;
    tools: StructuredToolInterface[];
    signal?: AbortSignal;
  }): Promise<{ calls: PlannedCall[]; text: string; usage: Usage }>;
  /** Stream a grounded answer. Yields text deltas and returns usage. */
  stream(input: {
    system: string;
    prompt: string;
    /** The part of the prompt that the visitor typed. */
    visitorText?: string;
    signal?: AbortSignal;
  }): AsyncGenerator<string, Usage>;
}

/** Deterministic provider. The graph uses the rule-based planner and templates instead. */
export class MockProvider implements LlmProvider {
  readonly name = 'mock' as const;
  readonly model = 'rule-based-v1';
  readonly isMock = true;

  async plan(): Promise<{ calls: PlannedCall[]; text: string; usage: Usage }> {
    throw new Error('MockProvider does not plan; the graph uses the rule-based planner');
  }

  // eslint-disable-next-line require-yield
  async *stream(): AsyncGenerator<string, Usage> {
    throw new Error('MockProvider does not generate text; the graph uses templates');
  }
}

function toMessages(system: string, history: ChatTurn[], user: string): BaseMessage[] {
  return [
    new SystemMessage(system),
    ...history.map((turn) =>
      turn.role === 'user' ? new HumanMessage(turn.content) : new AIMessage(turn.content),
    ),
    new HumanMessage(user),
  ];
}

/**
 * Token usage of a message. Thinking models report thinking tokens only in the
 * total, and they are billed as output, so output is at least total - input.
 */
function usageOf(message: {
  usage_metadata?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    input_token_details?: { cache_read?: number };
    output_token_details?: { reasoning?: number };
  };
}): Usage {
  const usage = message.usage_metadata;
  if (!usage) return { inputTokens: null, outputTokens: null };
  const input = usage.input_tokens ?? 0;
  // The library turns a missing report into zeros.
  if (input === 0 && !usage.output_tokens && !usage.total_tokens)
    return { inputTokens: null, outputTokens: null };
  return {
    inputTokens: input,
    outputTokens: Math.max(usage.output_tokens ?? 0, (usage.total_tokens ?? 0) - input),
    cachedInputTokens: usage.input_token_details?.cache_read ?? null,
    reasoningTokens: usage.output_token_details?.reasoning ?? null,
    // The library drops the original report of some replies; `detailsOf` replaces this if it is there.
    raw: numbersIn(usage),
  };
}

/** What the response says about itself. Only the fields that are present. */
function detailsOf(message: { response_metadata?: Record<string, unknown> }): Partial<Usage> {
  const data = message.response_metadata ?? {};
  const details: Partial<Usage> = {};
  // Chat APIs send a finish reason; the Responses API sends a status and, if cut off, why.
  const incomplete = (data['incomplete_details'] as { reason?: unknown } | null)?.reason;
  const reason = data['finish_reason'] ?? incomplete ?? data['status'];
  if (typeof reason === 'string') details.finishReason = reason;
  const model = data['model_name'] ?? data['model'];
  if (typeof model === 'string') details.model = model;
  const raw = numbersIn(data['usage']);
  if (Object.keys(raw).length > 0) details.raw = raw;
  if (raw['cost'] !== undefined) details.reportedCost = raw['cost'];
  return details;
}

function numbersIn(value: unknown, path = ''): Record<string, number> {
  if (typeof value === 'number') return { [path]: value };
  if (typeof value !== 'object' || value === null) return {};
  return Object.assign(
    {},
    ...Object.entries(value).map(([key, v]) => numbersIn(v, path ? `${path}.${key}` : key)),
  ) as Record<string, number>;
}

const add = (a: number | null | undefined, b: number | null | undefined) =>
  a == null && b == null ? null : (a ?? 0) + (b ?? 0);

/** Visible text of a message. Content is a list of blocks when the model also returns thoughts. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block: { type?: string; text?: unknown }) =>
      block.type === 'text' && typeof block.text === 'string' ? block.text : '',
    )
    .join('');
}

/** Wraps any LangChain chat model that supports tool calling. */
export class LangChainProvider implements LlmProvider {
  readonly isMock = false;

  constructor(
    readonly name: string,
    readonly model: string,
    private readonly chat: BaseChatModel,
  ) {}

  async plan(input: {
    system: string;
    history: ChatTurn[];
    user: string;
    tools: StructuredToolInterface[];
    signal?: AbortSignal;
  }) {
    if (!this.chat.bindTools)
      throw new ProviderUnavailableError(`${this.model} does not support tool calling`);
    try {
      const response = await this.chat
        .bindTools(input.tools)
        .invoke(toMessages(input.system, input.history, input.user), { signal: input.signal });
      const calls = (response.tool_calls ?? []).map((c, index) => ({
        id: c.id ?? `call_${index}`,
        name: c.name,
        args: c.args,
      }));
      const text = textOf(response.content);
      const usage: Usage = {
        ...usageOf(response),
        finishReason: null,
        ...detailsOf(response),
      };
      if (calls.length === 0 && !text.trim()) throw new EmptyReplyError(this.name, usage);
      return { calls, text, usage };
    } catch (error) {
      if (error instanceof EmptyReplyError) throw error;
      if (input.signal?.aborted) throw error;
      throw new ProviderUnavailableError(`${this.name} planning failed`, error);
    }
  }

  async *stream(input: {
    system: string;
    prompt: string;
    signal?: AbortSignal;
  }): AsyncGenerator<string, Usage> {
    let usage: Usage = { inputTokens: null, outputTokens: null, finishReason: null };
    let hasText = false;
    try {
      const stream = await this.chat.stream(
        [new SystemMessage(input.system), new HumanMessage(input.prompt)],
        { signal: input.signal },
      );
      for await (const chunk of stream) {
        if (chunk.usage_metadata) {
          // Chunks carry the tokens added since the previous chunk.
          const added = usageOf(chunk);
          usage = {
            ...usage,
            inputTokens: add(usage.inputTokens, added.inputTokens),
            outputTokens: add(usage.outputTokens, added.outputTokens),
            cachedInputTokens: add(usage.cachedInputTokens, added.cachedInputTokens),
            reasoningTokens: add(usage.reasoningTokens, added.reasoningTokens),
          };
        }
        Object.assign(usage, detailsOf(chunk));
        const text = textOf(chunk.content);
        hasText ||= text.trim() !== '';
        if (text) yield text;
      }
      if (!hasText) throw new EmptyReplyError(this.name, usage);
      return usage;
    } catch (error) {
      if (error instanceof EmptyReplyError) throw error;
      if (input.signal?.aborted) throw error;
      throw new ProviderUnavailableError(`${this.name} generation failed`, error);
    }
  }
}

export const DEFAULT_MODELS: Record<'openai' | 'gemini', string> = {
  openai: 'gpt-4.1-mini',
  gemini: 'gemini-2.5-flash',
};

/**
 * Build the configured provider. Keys stay server-side; a missing key is a
 * configuration error rather than a silent fallback to mock.
 */
export async function createLlmProvider(config: LlmConfig): Promise<LlmProvider> {
  switch (config.provider) {
    case 'mock':
      return new MockProvider();
    case 'openai': {
      if (!config.openaiApiKey) throw new Error('LLM_PROVIDER=openai requires OPENAI_API_KEY');
      const { ChatOpenAI } = await import('@langchain/openai');
      const model = config.model ?? DEFAULT_MODELS.openai;
      return new LangChainProvider(
        'openai',
        model,
        new ChatOpenAI({
          model,
          apiKey: config.openaiApiKey,
          temperature: 0,
          timeout: config.timeoutMs,
          maxRetries: config.maxRetries,
          maxTokens: config.maxOutputTokens,
          streamUsage: true,
        }),
      );
    }
    case 'gemini': {
      if (!config.googleApiKey) throw new Error('LLM_PROVIDER=gemini requires GOOGLE_API_KEY');
      const { ChatGoogleGenerativeAI } = await import('@langchain/google-genai');
      const model = config.model ?? DEFAULT_MODELS.gemini;
      return new LangChainProvider(
        'gemini',
        model,
        new ChatGoogleGenerativeAI({
          model,
          apiKey: config.googleApiKey,
          // Deprecated from Gemini 3.5 on; newer models may reject it.
          ...(/^gemini-(1|2)\b/.test(model) ? { temperature: 0 } : {}),
          maxRetries: config.maxRetries,
          maxOutputTokens: config.maxOutputTokens,
        }),
      );
    }
    case 'openai-compatible': {
      const {
        baseUrl,
        apiKey,
        protocol = 'chat-completions',
        reasoningEffort,
      } = config.gateway ?? {};
      const url = parseGatewayUrl(baseUrl);
      if (!apiKey) throw new Error('LLM_PROVIDER=openai-compatible requires LLM_API_KEY');
      if (!config.model) throw new Error('LLM_PROVIDER=openai-compatible requires LLM_MODEL');
      const { ChatOpenAI } = await import('@langchain/openai');
      return new LangChainProvider(
        'openai-compatible',
        config.model,
        new ChatOpenAI({
          model: config.model,
          apiKey,
          timeout: config.timeoutMs,
          maxRetries: config.maxRetries,
          maxTokens: config.maxOutputTokens,
          streamUsage: true,
          // Explicit: the library would otherwise choose by model name.
          useResponsesApi: protocol === 'responses',
          // The Responses API would turn optional tool arguments into required ones.
          supportsStrictToolCalling: false,
          // Ask the provider not to store the conversation.
          ...(protocol === 'responses' ? { zdrEnabled: true } : {}),
          ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
          // No `temperature`: reasoning models reject it.
          configuration: {
            baseURL: url.href.replace(/\/$/, ''),
            fetch: gatewayFetch(url),
            // Identifiers of an OpenAI account in the environment are none of the gateway's business.
            organization: null,
            project: null,
          },
        }),
      );
    }
  }
}

/** Abort an operation after `ms`, combined with an optional caller signal. */
export function withTimeout(ms: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
