import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { KnowledgeRetriever } from '@careguide/ai';
import { toCitations } from '@careguide/ai';
import type { Database } from '@careguide/database';
import {
  DocTypeSchema,
  DomainIdSchema,
  LocaleSchema,
  RetrievalModeSchema,
  type DomainId,
} from '@careguide/shared';
import { DATABASE, KNOWLEDGE } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.js';
import { DomainError } from '@careguide/domain';

/** Requests without a domain mean healthcare, so that links to its documents keep working. */
const DomainQuerySchema = z.object({ domain: DomainIdSchema.default('healthcare') });

const SearchQuerySchema = DomainQuerySchema.extend({
  q: z.string().trim().min(2).max(300),
  mode: RetrievalModeSchema.default('lexical'),
  clinic: z.string().max(80).optional(),
  language: LocaleSchema.optional(),
  docType: DocTypeSchema.optional(),
  k: z.coerce.number().int().min(1).max(20).default(5),
});

@ApiTags('knowledge')
@Controller('knowledge')
export class KnowledgeController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(KNOWLEDGE) private readonly retriever: KnowledgeRetriever,
  ) {}

  @Get('documents')
  @ApiOperation({ summary: 'Indexed documents of one domain with chunk and embedding counts' })
  async documents(@Query(new ZodPipe(DomainQuerySchema)) { domain }: { domain: DomainId }) {
    const docs = await this.db.knowledgeDocument.findMany({
      where: { domain },
      orderBy: { sourcePath: 'asc' },
      include: {
        clinic: { select: { name: true, slug: true } },
        _count: { select: { chunks: true } },
      },
    });
    const embedded = await this.db.$queryRaw<
      Array<{ document_id: string; model: string; n: bigint }>
    >`
      SELECT ch.document_id, e.model, count(*) AS n FROM chunk_embeddings e
      JOIN document_chunks ch ON ch.id = e.chunk_id
      JOIN knowledge_documents d ON d.id = ch.document_id
      WHERE d.domain = ${domain} GROUP BY 1, 2`;
    return docs.map((d) => ({
      id: d.id,
      sourcePath: d.sourcePath,
      title: d.title,
      language: d.language,
      docType: d.docType,
      clinic: d.clinic,
      chunks: d._count.chunks,
      contentHash: d.contentHash.slice(0, 12),
      chunkConfig: d.chunkConfig,
      updatedAt: d.updatedAt.toISOString(),
      embeddings: embedded
        .filter((e) => e.document_id === d.id)
        .map((e) => ({ model: e.model, chunks: Number(e.n) })),
    }));
  }

  @Get('documents/:id')
  @ApiOperation({ summary: 'A document with its chunks; 404 when it belongs to another domain' })
  async document(
    @Param('id') id: string,
    @Query(new ZodPipe(DomainQuerySchema)) { domain }: { domain: DomainId },
  ) {
    const doc = await this.db.knowledgeDocument.findFirst({
      where: { id, domain },
      include: {
        clinic: { select: { name: true, slug: true } },
        chunks: {
          orderBy: { chunkIndex: 'asc' },
          select: { id: true, chunkIndex: true, heading: true, content: true, tokenCount: true },
        },
      },
    });
    if (!doc) throw new DomainError('NOT_FOUND', 'Document not found');
    return { ...doc, updatedAt: doc.updatedAt.toISOString() };
  }

  @Get('search')
  @ApiOperation({ summary: 'Run retrieval directly (lexical, vector or hybrid) for inspection' })
  async search(@Query(new ZodPipe(SearchQuerySchema)) query: z.infer<typeof SearchQuerySchema>) {
    const result = await this.retriever.retrieve(
      query.q,
      query.mode,
      {
        domain: query.domain,
        filter: { clinicSlug: query.clinic, language: query.language, docType: query.docType },
      },
      query.k,
    );
    return {
      requestedMode: query.mode,
      mode: result.mode,
      description: result.description,
      latencyMs: result.latencyMs,
      vectorAvailable: this.retriever.vectorAvailable,
      results: toCitations(result.chunks).map((c, i) => ({
        ...c,
        termCoverage: result.chunks[i]!.termCoverage,
        similarity: result.chunks[i]!.similarity ?? null,
      })),
    };
  }
}
