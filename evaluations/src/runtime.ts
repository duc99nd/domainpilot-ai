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

export async function embeddingProvider(override?: string) {
  const provider = (override ?? env('EMBEDDING_PROVIDER', 'none')) as EmbeddingProviderName;
  return createEmbeddingProvider({
    provider,
    model: env('EMBEDDING_MODEL'),
    openaiApiKey: env('OPENAI_API_KEY'),
    googleApiKey: env('GOOGLE_API_KEY'),
  });
}

export function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const next = process.argv[index + 1];
  return next && !next.startsWith('--') ? next : 'true';
}
