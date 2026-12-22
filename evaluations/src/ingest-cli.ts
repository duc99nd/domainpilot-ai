/**
 * Idempotent knowledge-base ingestion.
 *
 *   pnpm ai:ingest                       # chunk + keyword index (no embeddings)
 *   pnpm ai:ingest --embeddings local    # also embed with the local multilingual model
 *   pnpm ai:ingest --embeddings local --reembed
 *
 * Remote embeddings (openai, gemini) also need --billing-confirmed.
 */
import { ingestKnowledgeBase } from '@careguide/ai';
import { parseIngestOptions } from './run-options.js';
import { KNOWLEDGE_BASE_ROOT, db, embeddingProvider, env } from './runtime.js';

const options = parseIngestOptions(process.argv.slice(2), process.env);

const database = db();
try {
  const embeddings = await embeddingProvider(options.embeddings);
  const report = await ingestKnowledgeBase(database, {
    root: KNOWLEDGE_BASE_ROOT,
    chunkSize: Number(env('CHUNK_SIZE', '700')),
    overlap: Number(env('CHUNK_OVERLAP', '100')),
    embeddings,
    reembed: options.reembed,
    log: options.verbose ? (m) => console.info(m) : undefined,
  });
  console.info('Ingestion complete', report);
  if (!embeddings)
    console.info('No embedding provider configured: retrieval will run in lexical (keyword) mode.');
} finally {
  await database.$disconnect();
}
