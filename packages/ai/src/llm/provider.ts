import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages';
import type { StructuredToolInterface } from '@langchain/core/tools';

export type LlmProviderName = 'mock' | 'openai' | 'gemini';

export interface LlmConfig {
  provider: LlmProviderName;
  model?: string;
  timeoutMs: number;
  maxRetries: number;
  maxOutputTokens: number;
  openaiApiKey?: string;
  googleApiKey?: string;
}

export interface Usage {
  inputTokens: number | null;
  outputTokens: number | null;
  /** Why the model stopped, as the provider names it (STOP, MAX_TOKENS, SAFETY, …). */
  finishReason?: string | null;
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
  readonly name: LlmProviderName | 'scripted';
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
  usage_metadata?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
}): Usage {
  const usage = message.usage_metadata;
  if (!usage) return { inputTokens: null, outputTokens: null };
  const input = usage.input_tokens ?? 0;
  return {
    inputTokens: input,
    outputTokens: Math.max(usage.output_tokens ?? 0, (usage.total_tokens ?? 0) - input),
  };
}

function finishReasonOf(message: { response_metadata?: Record<string, unknown> }): string | null {
  const reason = message.response_metadata?.['finish_reason'];
  return typeof reason === 'string' ? reason : null;
}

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
    readonly name: 'openai' | 'gemini',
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
      const usage = { ...usageOf(response), finishReason: finishReasonOf(response) };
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
            inputTokens: (usage.inputTokens ?? 0) + (added.inputTokens ?? 0),
            outputTokens: (usage.outputTokens ?? 0) + (added.outputTokens ?? 0),
          };
        }
        usage.finishReason = finishReasonOf(chunk) ?? usage.finishReason;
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

export const DEFAULT_MODELS: Record<Exclude<LlmProviderName, 'mock'>, string> = {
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
  }
}

/** Abort an operation after `ms`, combined with an optional caller signal. */
export function withTimeout(ms: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
