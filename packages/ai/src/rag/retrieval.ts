import type { Database } from '@careguide/database';
import { Prisma } from '@careguide/database';
import {
  normalizeText,
  tokenize,
  type Citation,
  type DocType,
  type KnowledgeFilter,
  type Locale,
  type RetrievalMode,
} from '@careguide/shared';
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

/**
 * Bilingual, accent-folded query expansion. Documents exist in both languages
 * and users mix them ("parking o Moc Lan"), so a few domain synonyms raise
 * keyword recall without a model. Keys and values are already folded.
 */
const SYNONYMS: Record<string, string[]> = {
  parking: ['gui', 'xe', 'do'],
  gui: ['parking'],
  'do xe': ['parking', 'gui'],
  'gui xe': ['parking'],
  payment: ['thanh', 'toan'],
  pay: ['payment', 'thanh', 'toan'],
  'thanh toan': ['payment'],
  insurance: ['bao', 'hiem'],
  'bao hiem': ['insurance'],
  documents: ['giay', 'to', 'mang', 'theo'],
  bring: ['mang', 'theo', 'documents'],
  'giay to': ['documents'],
  cancel: ['huy', 'cancellation'],
  cancellation: ['huy', 'cancel'],
  huy: ['cancel', 'cancellation'],
  reschedule: ['doi', 'lich', 'rescheduling'],
  'doi lich': ['reschedule', 'rescheduling'],
  wheelchair: ['xe', 'lan', 'accessibility'],
  'xe lan': ['wheelchair', 'tiep', 'can'],
  accessible: ['accessibility', 'tiep', 'can'],
  hours: ['gio', 'mo', 'cua', 'opening'],
  open: ['opening', 'gio', 'mo', 'cua'],
  'gio mo cua': ['opening', 'hours'],
  'mo cua': ['opening', 'hours'],
  'gio lam viec': ['opening', 'hours', 'mo', 'cua'],
  video: ['truc', 'tuyen', 'online'],
  online: ['video', 'truc', 'tuyen'],
  facilities: ['tien', 'ich'],
  'tien ich': ['facilities'],
  privacy: ['rieng', 'tu', 'retention'],
  keep: ['kept', 'stored', 'retention', 'luu'],
  history: ['conversation', 'conversations', 'chat'],
  luu: ['kept', 'stored', 'retention'],
  card: ['the'],
};

/**
 * Terms that occur in nearly every document of this corpus ("clinic",
 * "phòng khám", "bác sĩ"). Postgres FTS has no IDF weighting, so leaving them in
 * lets generic chunks outrank specific ones.
 */
const CORPUS_STOPWORDS = new Set([
  'phong',
  'kham',
  'clinic',
  'bac',
  'si',
  'doctor',
  'benh',
  'vien',
  'demo',
  'careguide',
]);

export function expandQueryTerms(query: string): string[] {
  const folded = normalizeText(query);
  const terms = new Set(tokenize(query));
  for (const [phrase, extra] of Object.entries(SYNONYMS)) {
    if (new RegExp(`(^|\\s)${phrase}(\\s|$)`).test(folded)) extra.forEach((t) => terms.add(t));
  }
  // Only plain ascii word characters reach the tsquery; everything else was folded or dropped.
  return [...terms].filter(
    (t) => /^[a-z0-9]+$/.test(t) && t.length > 1 && !CORPUS_STOPWORDS.has(t),
  );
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

function filterSql(filter: KnowledgeFilter): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`TRUE`];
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
    filter: KnowledgeFilter = {},
    topK = this.options.topK,
  ): Promise<RetrievalResult> {
    const started = performance.now();
    const effective = this.effectiveMode(mode);
    const terms = expandQueryTerms(query);
    let chunks: RetrievedChunk[];
    let description: string;
    if (effective === 'lexical') {
      chunks = await this.lexical(terms, filter, topK);
      description =
        mode === 'lexical'
          ? 'lexical(postgres-fts)'
          : `lexical(postgres-fts) — ${mode} requested but no embedding model is configured`;
    } else if (effective === 'vector') {
      chunks = await this.vector(query, terms, filter, topK);
      description = `vector(pgvector:${this.embeddings!.model})`;
    } else {
      chunks = await this.hybrid(query, terms, filter, topK);
      description = `hybrid(rrf: postgres-fts + pgvector:${this.embeddings!.model})`;
    }
    return {
      mode: effective,
      description,
      chunks,
      latencyMs: Math.round(performance.now() - started),
    };
  }

  async lexical(terms: string[], filter: KnowledgeFilter, topK: number): Promise<RetrievedChunk[]> {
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
        AND ${filterSql(filter)}
      ORDER BY score DESC, ch.id ASC
      LIMIT ${topK}`;
    return rows.map((row) => this.toChunk(row, terms));
  }

  async vector(
    query: string,
    terms: string[],
    filter: KnowledgeFilter,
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
        AND ${filterSql(filter)}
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
    filter: KnowledgeFilter,
    topK: number,
    k = 60,
  ): Promise<RetrievedChunk[]> {
    const depth = Math.max(topK * 4, 20);
    const [lexical, vector] = await Promise.all([
      this.lexical(terms, filter, depth),
      this.vector(query, terms, filter, depth),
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
