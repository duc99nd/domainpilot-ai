import { Controller, Get, Inject, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { missingData, type Database } from '@careguide/database';
import type { AppConfig } from '../config.js';
import { CONFIG, DATABASE } from '../common/tokens.js';

/** Repeated probes within this time get the last answer, so nobody can load the database. */
const REMEMBER_MS = 10_000;

@ApiTags('health')
@Controller()
export class HealthController {
  private readonly logger = new Logger('Readiness');
  private last: { at: number; missing: Promise<string[]> } | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Liveness: the process is up. Reads no data.' })
  health() {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness: migrations, extensions, catalog, documents and slots' })
  async ready() {
    if (!this.last || Date.now() - this.last.at > REMEMBER_MS)
      this.last = {
        at: Date.now(),
        missing: missingData(this.db).catch(() => ['database connection']),
      };
    const missing = await this.last.missing;
    if (missing.length > 0) {
      // Details are for the log of the owner; the reply is public.
      this.logger.warn(`Not ready: ${missing.join(', ')}`);
      throw new ServiceUnavailableException({
        code: 'NOT_READY',
        message: 'The demo data is not complete',
        ...(this.config.PUBLIC_MODE ? {} : { missing }),
      });
    }
    if (this.config.PUBLIC_MODE) return { status: 'ready' };
    return {
      status: 'ready',
      llmProvider: this.config.LLM_PROVIDER,
      retrievalMode: this.config.RETRIEVAL_MODE,
      embeddingProvider: this.config.EMBEDDING_PROVIDER,
    };
  }
}
