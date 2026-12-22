import type { Database } from '@careguide/database';
import {
  chunkConfigKey,
  chunkDocument,
  loadKnowledgeBase,
  sha256,
  type ChunkOptions,
} from './documents.js';
import { toVectorLiteral, type EmbeddingProvider } from './embeddings.js';

export interface IngestOptions extends ChunkOptions {
  root: string;
  embeddings?: EmbeddingProvider | null;
  /** Re-embed every chunk for this model even if hashes match. */
  reembed?: boolean;
  log?: (message: string) => void;
}

export interface IngestReport {
  documents: number;
  created: number;
  updated: number;
  unchanged: number;
  removed: number;
  chunks: number;
  embeddingModel: string | null;
  embedded: number;
  embeddingsUpToDate: number;
}

export function documentId(sourcePath: string): string {
  return `doc_${sha256(sourcePath).slice(0, 16)}`;
}

/**
 * Idempotent, incremental ingestion.
 *  1. Documents whose content hash and chunking config are unchanged are skipped.
 *  2. Changed documents are re-chunked; their old chunks (and embeddings) are
 *     deleted by cascade.
 *  3. Documents removed from disk are deleted.
 *  4. If an embedding provider is configured, only chunks without a current
 *     embedding for that model (or whose text hash changed) are embedded.
 */
export async function ingestKnowledgeBase(
  db: Database,
  options: IngestOptions,
): Promise<IngestReport> {
  const log = options.log ?? (() => undefined);
  const config = chunkConfigKey(options);
  const docs = await loadKnowledgeBase(options.root);
  const clinics = await db.clinic.findMany({ select: { id: true, slug: true } });
  const clinicIds = new Map(clinics.map((c) => [c.slug, c.id]));

  const report: IngestReport = {
    documents: docs.length,
    created: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    chunks: 0,
    embeddingModel: options.embeddings?.model ?? null,
    embedded: 0,
    embeddingsUpToDate: 0,
  };

  const existing = new Map(
    (
      await db.knowledgeDocument.findMany({
        select: {
          id: true,
          domain: true,
          sourcePath: true,
          contentHash: true,
          chunkConfig: true,
        },
      })
    ).map((d) => [d.sourcePath, d]),
  );

  for (const doc of docs) {
    const id = documentId(doc.sourcePath);
    const previous = existing.get(doc.sourcePath);
    existing.delete(doc.sourcePath);
    if (
      previous &&
      previous.domain === doc.domain &&
      previous.contentHash === doc.contentHash &&
      previous.chunkConfig === config
    ) {
      report.unchanged += 1;
      continue;
    }
    const clinicId = doc.clinicSlug ? clinicIds.get(doc.clinicSlug) : null;
    if (doc.clinicSlug && !clinicId)
      throw new Error(`${doc.sourcePath} references unknown clinic "${doc.clinicSlug}"`);
    const chunks = chunkDocument(doc, options);
    await db.$transaction(async (tx) => {
      const data = {
        domain: doc.domain,
        sourcePath: doc.sourcePath,
        title: doc.title,
        language: doc.language,
        docType: doc.docType,
        clinicId: clinicId ?? null,
        contentHash: doc.contentHash,
        chunkConfig: config,
      };
      await tx.knowledgeDocument.upsert({ where: { id }, create: { id, ...data }, update: data });
      await tx.documentChunk.deleteMany({ where: { documentId: id } });
      await tx.documentChunk.createMany({
        data: chunks.map((chunk) => ({
          id: `${id}_${chunk.index}`,
          documentId: id,
          chunkIndex: chunk.index,
          heading: chunk.heading,
          content: chunk.content,
          searchText: chunk.searchText,
          contentHash: chunk.contentHash,
          tokenCount: chunk.tokenCount,
        })),
      });
    });
    if (previous) report.updated += 1;
    else report.created += 1;
    log(`${previous ? 'updated' : 'created'} ${doc.sourcePath} (${chunks.length} chunks)`);
  }

  for (const stale of existing.values()) {
    await db.knowledgeDocument.delete({ where: { id: stale.id } });
    report.removed += 1;
    log(`removed ${stale.sourcePath}`);
  }

  report.chunks = await db.documentChunk.count();
  if (options.embeddings) {
    const result = await embedChunks(db, options.embeddings, {
      reembed: options.reembed ?? false,
      log,
    });
    report.embedded = result.embedded;
    report.embeddingsUpToDate = result.upToDate;
  }
  return report;
}

async function embedChunks(
  db: Database,
  provider: EmbeddingProvider,
  options: { reembed: boolean; log: (m: string) => void },
): Promise<{ embedded: number; upToDate: number }> {
  const chunks = await db.documentChunk.findMany({
    select: {
      id: true,
      heading: true,
      content: true,
      contentHash: true,
      document: { select: { title: true } },
      embeddings: {
        where: { model: provider.model },
        select: { contentHash: true, dimensions: true },
      },
    },
    orderBy: { id: 'asc' },
  });
  const pending = chunks.filter((chunk) => {
    const current = chunk.embeddings[0];
    return (
      options.reembed ||
      !current ||
      current.contentHash !== chunk.contentHash ||
      current.dimensions !== provider.dimensions
    );
  });
  options.log(`embedding ${pending.length} of ${chunks.length} chunks with ${provider.model}`);

  const batchSize = 32;
  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    const vectors = await provider.embedDocuments(
      batch.map((c) => `${c.document.title} › ${c.heading}\n${c.content}`),
    );
    for (const [index, chunk] of batch.entries()) {
      const vector = vectors[index];
      if (!vector || vector.length !== provider.dimensions) {
        throw new Error(
          `Embedding dimension mismatch for ${provider.model}: expected ${provider.dimensions}, got ${vector?.length}`,
        );
      }
      // Parameterized raw SQL: Prisma has no native vector type.
      await db.$executeRaw`
        INSERT INTO chunk_embeddings (id, chunk_id, model, dimensions, content_hash, embedding)
        VALUES (gen_random_uuid(), ${chunk.id}, ${provider.model}, ${provider.dimensions}, ${chunk.contentHash}, ${toVectorLiteral(vector)}::vector)
        ON CONFLICT (chunk_id, model) DO UPDATE
          SET embedding = EXCLUDED.embedding,
              dimensions = EXCLUDED.dimensions,
              content_hash = EXCLUDED.content_hash,
              created_at = now()`;
    }
    options.log(`  embedded ${Math.min(i + batchSize, pending.length)}/${pending.length}`);
  }
  return { embedded: pending.length, upToDate: chunks.length - pending.length };
}
