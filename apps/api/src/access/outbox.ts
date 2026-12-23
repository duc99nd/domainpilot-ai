import { Logger } from '@nestjs/common';
import { CallRefusedError } from '@careguide/ai';

/**
 * Results of requests that could not be written to the ledger, for example because the database
 * was away for a moment. Until they are written, their payer sends nothing: the ledger would
 * not know a refused key or a cost above its bound. Any request and the shutdown try again.
 * Lost in a crash, or if the database is still away at the end, which leaves the full
 * reservation in place; `ai:access unresolved` lists those.
 */
export class LedgerOutbox {
  private readonly logger = new Logger('AiLedger');
  private readonly waiting = new Map<string, { payer: string; write: () => Promise<void> }>();

  /** Write now, or keep it for the next request of the same payer. Never throws. */
  async write(payer: string, ticket: string, write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch {
      this.waiting.set(ticket, { payer, write });
      this.logger.warn(`The result of request ${ticket} is not recorded yet; its payer waits`);
    }
  }

  /** Try to write everything, also for payers that will not come back. */
  async flushAll(): Promise<void> {
    await Promise.all(
      [...this.waiting].map(async ([ticket, { write }]) => {
        try {
          await write();
        } catch {
          return;
        }
        this.waiting.delete(ticket);
        this.logger.log(`The result of request ${ticket} is recorded now`);
      }),
    );
  }

  /** Throws while a result of this payer still cannot be written. */
  async flush(payer: string): Promise<void> {
    await this.flushAll();
    for (const entry of this.waiting.values())
      if (entry.payer === payer) throw new CallRefusedError('AI_STORE_UNAVAILABLE');
  }
}
