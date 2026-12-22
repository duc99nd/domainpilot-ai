import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ApiRequest } from './quota.js';

/**
 * Append-only record of every request that can cost money. A request is written
 * before it is sent and again when it ends, so a crash or a case that was cut
 * off cannot hide one. Contains no conversation text and no key.
 */
export interface LedgerEntry extends ApiRequest {
  id: string;
  caseId: string | null;
}

type Line =
  | { event: 'sent'; id: string; at: string; caseId: string | null; purpose: ApiRequest['purpose'] }
  | ({ event: 'done'; at: string } & LedgerEntry);

export class RequestLedger {
  private readonly lines: Line[];

  constructor(private readonly file: string) {
    this.lines = existsSync(file)
      ? readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Line)
      : [];
  }

  /** Requests ever sent, whether or not their case was completed. */
  get sent(): number {
    return this.lines.filter((line) => line.event === 'sent').length;
  }

  get entries(): LedgerEntry[] {
    return this.lines.filter((line) => line.event === 'done');
  }

  start(entry: { id: string; caseId: string | null; purpose: ApiRequest['purpose'] }): void {
    this.append({ event: 'sent', at: new Date().toISOString(), ...entry });
  }

  finish(entry: LedgerEntry): void {
    this.append({ event: 'done', at: new Date().toISOString(), ...entry });
  }

  private append(line: Line): void {
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, `${JSON.stringify(line)}\n`);
    this.lines.push(line);
  }
}
