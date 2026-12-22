import { Inject, Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import { maintainDemo, type Database } from '@careguide/database';
import { toLocalDate } from '@careguide/shared';
import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config.js';
import { CONFIG, DATABASE } from '../common/tokens.js';

const RETRY_MS = 10 * 60_000;

/**
 * Starts the daily upkeep after a start and with the first request of a new day. A free host
 * sleeps without visitors, so a timer would not run, and a health probe must not wake the
 * database. The request itself does not wait.
 */
@Injectable()
export class UpkeepMiddleware implements NestMiddleware {
  private readonly logger = new Logger('Upkeep');
  private doneFor = '';
  private nextTry = 0;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  use(_req: Request, _res: Response, next: NextFunction): void {
    next();
    void this.run();
  }

  async run(now = new Date()): Promise<void> {
    const today = toLocalDate(now);
    if (this.doneFor === today || now.getTime() < this.nextTry) return;
    // Also keeps parallel requests out while this one is working.
    this.nextTry = now.getTime() + RETRY_MS;
    try {
      const report = await maintainDemo(this.db, {
        now,
        retentionDays: this.config.RETENTION_DAYS,
      });
      this.doneFor = today;
      if (report) this.logger.log(`Upkeep done: ${JSON.stringify(report)}`);
    } catch {
      this.logger.warn('Upkeep failed and will be repeated later');
    }
  }
}
