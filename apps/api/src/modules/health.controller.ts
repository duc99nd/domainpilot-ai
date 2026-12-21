import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Database } from '@careguide/database';
import type { AppConfig } from '../config.js';
import { CONFIG, DATABASE } from '../common/tokens.js';

@ApiTags('health')
@Controller()
export class HealthController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Liveness: the process is up' })
  health() {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness: database reachable, seed and knowledge base present' })
  async ready() {
    try {
      const [providers, chunks, slots] = await Promise.all([
        this.db.provider.count(),
        this.db.documentChunk.count(),
        this.db.appointmentSlot.count({
          where: { startsAt: { gt: new Date() }, status: 'AVAILABLE' },
        }),
      ]);
      const embeddings = await this.db.chunkEmbedding.groupBy({
        by: ['model'],
        _count: { _all: true },
      });
      return {
        status: providers > 0 ? 'ready' : 'not_seeded',
        llmProvider: this.config.LLM_PROVIDER,
        retrievalMode: this.config.RETRIEVAL_MODE,
        embeddingProvider: this.config.EMBEDDING_PROVIDER,
        counts: { providers, chunks, upcomingAvailableSlots: slots },
        embeddings: embeddings.map((e) => ({ model: e.model, chunks: e._count._all })),
      };
    } catch {
      throw new ServiceUnavailableException({
        status: 'unavailable',
        code: 'DATABASE_UNREACHABLE',
      });
    }
  }
}
