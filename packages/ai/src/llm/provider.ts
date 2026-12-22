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

function usageOf(message: {
  usage_metadata?: { input_tokens?: number; output_tokens?: number };
}): Usage {
  return {
    inputTokens: message.usage_metadata?.input_tokens ?? null,
    outputTokens: message.usage_metadata?.output_tokens ?? null,
  };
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
      const text = typeof response.content === 'string' ? response.content : '';
      return { calls, text, usage: usageOf(response) };
    } catch (error) {
      if (input.signal?.aborted) throw error;
      throw new ProviderUnavailableError(`${this.name} planning failed`, error);
    }
  }

  async *stream(input: {
    system: string;
    prompt: string;
    signal?: AbortSignal;
  }): AsyncGenerator<string, Usage> {
    let usage: Usage = { inputTokens: null, outputTokens: null };
    try {
      const stream = await this.chat.stream(
        [new SystemMessage(input.system), new HumanMessage(input.prompt)],
        { signal: input.signal },
      );
      for await (const chunk of stream) {
        if (chunk.usage_metadata) usage = usageOf(chunk);
        const text = typeof chunk.content === 'string' ? chunk.content : '';
        if (text) yield text;
      }
      return usage;
    } catch (error) {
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
          temperature: 0,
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
