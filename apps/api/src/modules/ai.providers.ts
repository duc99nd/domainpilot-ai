import type { Provider } from '@nestjs/common';
import {
  ChatService,
  KnowledgeRetriever,
  createEmbeddingProvider,
  createLlmProvider,
} from '@careguide/ai';
import type { Database } from '@careguide/database';
import type { BookingService, DirectoryService, ProviderSearchService } from '@careguide/domain';
import type { AppConfig } from '../config.js';
import {
  AGENT,
  BOOKING,
  CONFIG,
  DATABASE,
  DIRECTORY,
  KNOWLEDGE,
  SEARCH,
} from '../common/tokens.js';

export const aiProviders: Provider[] = [
  {
    provide: KNOWLEDGE,
    inject: [CONFIG, DATABASE],
    useFactory: async (config: AppConfig, db: Database) => {
      const embeddings = await createEmbeddingProvider({
        provider: config.EMBEDDING_PROVIDER,
        model: config.EMBEDDING_MODEL,
        openaiApiKey: config.OPENAI_API_KEY,
        googleApiKey: config.GOOGLE_API_KEY,
      });
      return new KnowledgeRetriever(db, embeddings, {
        topK: config.RETRIEVAL_TOP_K,
        minVectorSimilarity: config.RETRIEVAL_MIN_SCORE,
      });
    },
  },
  {
    provide: AGENT,
    inject: [CONFIG, DATABASE, SEARCH, DIRECTORY, BOOKING, KNOWLEDGE],
    useFactory: async (
      config: AppConfig,
      db: Database,
      search: ProviderSearchService,
      directory: DirectoryService,
      booking: BookingService,
      retriever: KnowledgeRetriever,
    ) => {
      const provider = await createLlmProvider({
        provider: config.LLM_PROVIDER,
        model: config.LLM_MODEL,
        timeoutMs: config.LLM_TIMEOUT_MS,
        maxRetries: config.LLM_MAX_RETRIES,
        maxOutputTokens: config.LLM_MAX_OUTPUT_TOKENS,
        openaiApiKey: config.OPENAI_API_KEY,
        googleApiKey: config.GOOGLE_API_KEY,
        gateway: {
          baseUrl: config.LLM_BASE_URL,
          apiKey: config.LLM_API_KEY,
          protocol: config.LLM_API_PROTOCOL,
          reasoningEffort: config.LLM_REASONING_EFFORT,
        },
      });
      return new ChatService(db, { search, directory, booking, retriever }, provider, {
        maxToolCalls: config.AGENT_MAX_TOOL_CALLS,
        maxInputChars: config.CHAT_MAX_INPUT_CHARS,
        llmTimeoutMs: config.LLM_TIMEOUT_MS,
        retrievalMode: retriever.effectiveMode(config.RETRIEVAL_MODE),
        topK: config.RETRIEVAL_TOP_K,
      });
    },
  },
];
