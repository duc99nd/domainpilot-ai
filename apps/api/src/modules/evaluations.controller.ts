import { Controller, Get, Inject, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Database } from '@careguide/database';
import { DomainError } from '@careguide/domain';
import type { AppConfig } from '../config.js';
import { CONFIG, DATABASE } from '../common/tokens.js';

/** Read-only access to stored evaluation runs (produced by `pnpm ai:evaluate`). */
@ApiTags('evaluations')
@Controller('evaluations')
export class EvaluationsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('runs')
  @ApiOperation({ summary: 'Latest evaluation runs, newest first' })
  async runs() {
    const runs = await this.db.evaluationRun.findMany({
      orderBy: { startedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        domain: true,
        suite: true,
        mode: true,
        category: true,
        datasetVersion: true,
        caseCount: true,
        metrics: true,
        startedAt: true,
        finishedAt: true,
      },
    });
    return runs.map((r) => ({
      ...r,
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt.toISOString(),
    }));
  }

  @Get('runs/:id')
  @ApiOperation({ summary: 'One run including per-case results' })
  async run(@Param('id', new ParseUUIDPipe()) id: string) {
    const run = await this.db.evaluationRun.findUnique({ where: { id } });
    if (!run) throw new DomainError('NOT_FOUND', 'Evaluation run not found');
    return {
      ...run,
      // Questions, answers and errors of single cases have not been reviewed for the public.
      ...(this.config.PUBLIC_MODE ? { cases: [] } : {}),
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt.toISOString(),
    };
  }
}
