import type { Database } from '@careguide/database';
import { Prisma } from '@careguide/database';
import {
  normalizeText,
  tokenize,
  type Citation,
  type DocType,
  type DomainId,
  type KnowledgeFilter,
  type Locale,
  type RetrievalMode,
} from '@careguide/shared';
import { CORPORA } from './corpus.js';
import { toVectorLiteral, type EmbeddingProvider } from './embeddings.js';

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  title: string;
  heading: string;
  content: string;
  sourcePath: string;
  docType: DocType;
  language: Locale;
  clinicName: string | null;
  /** Mode-specific score: ts_rank_cd, cosine similarity, or RRF score. */
  score: number;
  /** Share of the query's content terms that appear in the chunk (0-1). */
  termCoverage: number;
  /** Cosine similarity, when a vector retriever scored this chunk. */
  similarity?: number;
}

export interface RetrievalResult {
  mode: RetrievalMode;
  /** What actually ran, e.g. "hybrid(lexical+vector:Xenova/multilingual-e5-small)". */
  description: string;
  chunks: RetrievedChunk[];
  latencyMs: number;
}

export function expandQueryTerms(query: string, domain: DomainId): string[] {
  const { synonyms, stopwords } = CORPORA[domain];
  const folded = normalizeText(query);
  const terms = new Set(tokenize(query));
  for (const [phrase, extra] of Object.entries(synonyms)) {
    if (new RegExp(`(^|\\s)${phrase}(\\s|$)`).test(folded)) extra.forEach((t) => terms.add(t));
  }
  // Only plain ascii word characters reach the tsquery; everything else was folded or dropped.
  return [...terms].filter((t) => /^[a-z0-9]+$/.test(t) && t.length > 1 && !stopwords.has(t));
}

function termCoverage(queryTerms: string[], searchText: string): number {
  if (queryTerms.length === 0) return 0;
  const words = new Set(searchText.split(/[^a-z0-9]+/));
  return queryTerms.filter((t) => words.has(t)).length / queryTerms.length;
}

interface ChunkRow {
  chunk_id: string;
  document_id: string;
  title: string;
  heading: string;
  content: string;
  search_text: string;
  source_path: string;
  doc_type: string;
  language: string;
  clinic_name: string | null;
  score: number;
}

/**
 * Which documents a search may see. The domain comes from the conversation or the page,
 * never from a model; it is part of every query, before anything is ranked.
 */
export interface SearchScope {
  domain: DomainId;
  filter?: KnowledgeFilter;
  /** Only documents that belong to no clinic, such as rules shared by all of them. */
  generalOnly?: boolean;
}

function scopeSql({ domain, filter = {}, generalOnly }: SearchScope): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`d.domain = ${domain}`];
  if (generalOnly) parts.push(Prisma.sql`d.clinic_id IS NULL`);
  if (filter.language) parts.push(Prisma.sql`d.language = ${filter.language}`);
  if (filter.docType) parts.push(Prisma.sql`d.doc_type = ${filter.docType}`);
  if (filter.clinicSlug) parts.push(Prisma.sql`c.slug = ${filter.clinicSlug}`);
  return Prisma.join(parts, ' AND ');
}

export interface RetrieverOptions {
  topK: number;
  /** Minimum cosine similarity for vector hits. */
  minVectorSimilarity: number;
}

export class KnowledgeRetriever {
  constructor(
    private readonly db: Database,
    private readonly embeddings: EmbeddingProvider | null,
    private readonly options: RetrieverOptions = { topK: 5, minVectorSimilarity: 0 },
  ) {}

  get vectorAvailable(): boolean {
    return this.embeddings !== null;
  }

  get embeddingModel(): string | null {
    return this.embeddings?.model ?? null;
  }

  /** Resolve the requested mode to one that can actually run. */
  effectiveMode(requested: RetrievalMode): RetrievalMode {
    return requested !== 'lexical' && !this.embeddings ? 'lexical' : requested;
  }

  async retrieve(
    query: string,
    mode: RetrievalMode,
    scope: SearchScope,
    topK = this.options.topK,
  ): Promise<RetrievalResult> {
    const started = performance.now();
    const effective = this.effectiveMode(mode);
    const terms = expandQueryTerms(query, scope.domain);
    let chunks: RetrievedChunk[];
    let description: string;
    if (effective === 'lexical') {
      chunks = await this.lexical(terms, scope, topK);
      description =
        mode === 'lexical'
          ? 'lexical(postgres-fts)'
          : `lexical(postgres-fts) — ${mode} requested but no embedding model is configured`;
    } else if (effective === 'vector') {
      chunks = await this.vector(query, terms, scope, topK);
      description = `vector(pgvector:${this.embeddings!.model})`;
    } else {
      chunks = await this.hybrid(query, terms, scope, topK);
      description = `hybrid(rrf: postgres-fts + pgvector:${this.embeddings!.model})`;
    }
    return {
      mode: effective,
      description,
      chunks,
      latencyMs: Math.round(performance.now() - started),
    };
  }

  async lexical(terms: string[], scope: SearchScope, topK: number): Promise<RetrievedChunk[]> {
    if (terms.length === 0) return [];
    // OR semantics with cover-density ranking: chunks matching more (and closer)
    // terms rank higher. Terms are pre-sanitized to [a-z0-9]+.
    const tsquery = terms.join(' | ');
    const rows = await this.db.$queryRaw<ChunkRow[]>`
      SELECT ch.id AS chunk_id, d.id AS document_id, d.title, ch.heading, ch.content, ch.search_text,
             d.source_path, d.doc_type, d.language, c.name AS clinic_name,
             ts_rank_cd(to_tsvector('simple', ch.search_text), to_tsquery('simple', ${tsquery}))::float8 AS score
      FROM document_chunks ch
      JOIN knowledge_documents d ON d.id = ch.document_id
      LEFT JOIN clinics c ON c.id = d.clinic_id
      WHERE to_tsvector('simple', ch.search_text) @@ to_tsquery('simple', ${tsquery})
        AND ${scopeSql(scope)}
      ORDER BY score DESC, ch.id ASC
      LIMIT ${topK}`;
    return rows.map((row) => this.toChunk(row, terms));
  }

  async vector(
    query: string,
    terms: string[],
    scope: SearchScope,
    topK: number,
  ): Promise<RetrievedChunk[]> {
    if (!this.embeddings) throw new Error('Vector retrieval requires an embedding provider');
    const vector = toVectorLiteral(await this.embeddings.embedQuery(query));
    // Exact cosine search over the model's vectors (see migration note on HNSW).
    const rows = await this.db.$queryRaw<ChunkRow[]>`
      SELECT ch.id AS chunk_id, d.id AS document_id, d.title, ch.heading, ch.content, ch.search_text,
             d.source_path, d.doc_type, d.language, c.name AS clinic_name,
             (1 - (e.embedding <=> ${vector}::vector))::float8 AS score
      FROM chunk_embeddings e
      JOIN document_chunks ch ON ch.id = e.chunk_id
      JOIN knowledge_documents d ON d.id = ch.document_id
      LEFT JOIN clinics c ON c.id = d.clinic_id
      WHERE e.model = ${this.embeddings.model}
        AND e.dimensions = ${this.embeddings.dimensions}
        AND ${scopeSql(scope)}
      ORDER BY e.embedding <=> ${vector}::vector ASC, ch.id ASC
      LIMIT ${topK}`;
    return rows
      .filter((r) => r.score >= this.options.minVectorSimilarity)
      .map((row) => ({ ...this.toChunk(row, terms), similarity: Number(row.score) }));
  }

  /**
   * Reciprocal Rank Fusion: score = Σ 1 / (k + rank). Rank-based fusion avoids
   * calibrating ts_rank against cosine similarity, which live on different scales.
   */
  async hybrid(
    query: string,
    terms: string[],
    scope: SearchScope,
    topK: number,
    k = 60,
  ): Promise<RetrievedChunk[]> {
    const depth = Math.max(topK * 4, 20);
    const [lexical, vector] = await Promise.all([
      this.lexical(terms, scope, depth),
      this.vector(query, terms, scope, depth),
    ]);
    return reciprocalRankFusion([lexical, vector], k).slice(0, topK);
  }

  private toChunk(row: ChunkRow, terms: string[]): RetrievedChunk {
    return {
      chunkId: row.chunk_id,
      documentId: row.document_id,
      title: row.title,
      heading: row.heading,
      content: row.content,
      sourcePath: row.source_path,
      docType: row.doc_type as DocType,
      language: row.language as Locale,
      clinicName: row.clinic_name,
      score: Number(row.score),
      termCoverage: termCoverage(terms, row.search_text),
    };
  }
}

export function reciprocalRankFusion(lists: RetrievedChunk[][], k = 60): RetrievedChunk[] {
  const fused = new Map<string, RetrievedChunk>();
  for (const list of lists) {
    list.forEach((chunk, rank) => {
      const contribution = 1 / (k + rank + 1);
      const existing = fused.get(chunk.chunkId);
      if (existing) {
        existing.score += contribution;
        existing.similarity ??= chunk.similarity;
      } else fused.set(chunk.chunkId, { ...chunk, score: contribution });
    });
  }
  return [...fused.values()].sort(
    (a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId),
  );
}

/** Turn retrieved chunks into numbered citations (1-based, in rank order). */
export function toCitations(chunks: RetrievedChunk[], snippetLength = 280): Citation[] {
  return chunks.map((chunk, index) => ({
    index: index + 1,
    chunkId: chunk.chunkId,
    documentId: chunk.documentId,
    title: chunk.title,
    heading: chunk.heading,
    sourcePath: chunk.sourcePath,
    docType: chunk.docType,
    language: chunk.language,
    clinicName: chunk.clinicName,
    snippet:
      chunk.content.length > snippetLength
        ? `${chunk.content.slice(0, snippetLength).trimEnd()}…`
        : chunk.content,
    score: Math.round(chunk.score * 10_000) / 10_000,
  }));
}
