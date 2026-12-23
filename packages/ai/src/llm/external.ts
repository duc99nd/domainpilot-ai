import { DEFAULT_CALL_LIMITS, MeteredTransport, type MeteredOptions } from './metered.js';
import { LangChainProvider, type LlmProvider } from './provider.js';

/** A provider for exactly one turn, with the transport that counted its requests. */
export interface ExternalProvider {
  provider: LlmProvider;
  transport: MeteredTransport;
}

export async function createExternalProvider(
  options: MeteredOptions & { timeoutMs: number },
): Promise<ExternalProvider> {
  const { route, limits = DEFAULT_CALL_LIMITS } = options;
  const transport = new MeteredTransport(options);
  const { ChatOpenAI } = await import('@langchain/openai');
  const model = new LangChainProvider(
    route.provider,
    route.model,
    new ChatOpenAI({
      model: route.model,
      // The transport adds the real credential. Nothing in the SDK ever holds it.
      apiKey: 'set-by-the-transport',
      // Longer than the deadline of a call, which is the caller's signal.
      timeout: options.timeoutMs * 2,
      maxRetries: 0,
      maxTokens: limits.maxOutputTokens,
      streamUsage: true,
      useResponsesApi: false,
      supportsStrictToolCalling: false,
      configuration: {
        baseURL: route.chatUrl.replace(/\/chat\/completions$/, ''),
        fetch: transport.fetch,
        organization: null,
        project: null,
      },
    }),
  );
  const provider: LlmProvider = {
    name: model.name,
    model: model.model,
    isMock: false,
    /** Drops the oldest messages until the request fits. Nothing is sent before it does. */
    async plan(input) {
      let { history } = input;
      transport.signal = input.signal;
      transport.visitorText = null;
      for (;;) {
        transport.refusal = null;
        try {
          return await model.plan({ ...input, history });
        } catch (error) {
          if (!transport.isTooLarge() || history.length === 0) throw error;
          history = history.slice(2);
        }
      }
    },
    stream(input) {
      transport.signal = input.signal;
      transport.visitorText = input.visitorText ?? null;
      return model.stream(input);
    },
  };
  return { provider, transport };
}
