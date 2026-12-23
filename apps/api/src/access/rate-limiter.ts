import { Logger } from '@nestjs/common';
import { CallRefusedError } from '@careguide/ai';
import type { Database } from '@careguide/database';
import { describeError } from '../common/describe-error.js';

export interface RateLimit {
  bucket: string;
  limit: number;
  windowMs: number;
}

/** Fixed-window limits in the database: a restart or a second process does not reset them. */
export class RateLimiter {
  private readonly logger = new Logger('RateLimiter');

  constructor(
    private readonly db: Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Count one request in every bucket. Throws when one of them is full. */
  async hit(code: string, limits: RateLimit[]): Promise<void> {
    const now = this.now().getTime();
    for (const { bucket, limit, windowMs } of limits) {
      const start = Math.floor(now / windowMs) * windowMs;
      const end = start + windowMs;
      let rows: Array<{ count: number }>;
      try {
        rows = await this.db.$queryRaw<Array<{ count: number }>>`
          INSERT INTO rate_windows (bucket, start_at, ends_at, count)
          VALUES (${bucket}, ${new Date(start)}, ${new Date(end)}, 1)
          ON CONFLICT (bucket, start_at) DO UPDATE SET count = rate_windows.count + 1
          RETURNING count`;
      } catch (error) {
        this.logger.error(`A limit could not be counted: ${describeError(error)}`);
        throw new CallRefusedError('AI_STORE_UNAVAILABLE');
      }
      if ((rows[0]?.count ?? 0) > limit) throw new CallRefusedError(code, end - now);
    }
  }
}
