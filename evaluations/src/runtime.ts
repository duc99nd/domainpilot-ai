import { fileURLToPath } from 'node:url';
import { createEmbeddingProvider, type EmbeddingProviderName } from '@careguide/ai';
import { createPrismaClient, loadRootEnv } from '@careguide/database';

loadRootEnv();

export const KNOWLEDGE_BASE_ROOT = fileURLToPath(
  new URL('../../data/knowledge-base', import.meta.url),
);

export function env(name: string, fallback?: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

export function db() {
  return createPrismaClient();
}

/** `offline`: use the local model only from its cache, without contacting the model hub. */
export async function embeddingProvider(provider: EmbeddingProviderName, offline = false) {
  return createEmbeddingProvider({
    provider,
    offline,
    model: env('EMBEDDING_MODEL'),
    openaiApiKey: env('OPENAI_API_KEY'),
    googleApiKey: env('GOOGLE_API_KEY'),
  });
}
