import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ApiRequest } from './quota.js';

/** Written before a request is sent, so that a crash cannot hide it. */
interface SentLine {
  event: 'sent';
  id: string;
  /** The invocation of the CLI that sent it. */
  run: string;
  at: string;
  caseId: string | null;
  purpose: ApiRequest['purpose'];
}

/** Written when the request ends, in whatever way. */
type DoneLine = { event: 'done'; id: string; at: string } & ApiRequest;

/** `result` is null if the process ended first: the request may still have been charged. */
export type LedgerRequest = Omit<SentLine, 'event'> & { result: ApiRequest | null };

/**
 * Append-only record of every request that can cost money, one file per gateway
 * host. Contains no conversation text and no key.
 *
 * Only one process at a time can write to it, and only a writer may send
 * requests: two processes that each counted the same earlier requests would
 * together exceed the budget.
 */
export class RequestLedger {
  private readonly sentLines: SentLine[] = [];
  private readonly results = new Map<string, ApiRequest>();
  /** Lines cut off by a crash. Each counts as a request, because it may have been one. */
  readonly unreadable: number = 0;

  private constructor(
    private readonly file: string,
    private lock: DatabaseSync | null,
  ) {
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    // Keep the next entry apart from one that a crash cut off.
    if (lock && text !== '' && !text.endsWith('\n')) appendFileSync(file, '\n');
    for (const line of text.split('\n').filter(Boolean)) {
      const parsed = parseLine(line);
      if (parsed) this.add(parsed);
      else this.unreadable += 1;
    }
  }

  /** Read without the right to send. Safe while another process writes. */
  static read(file: string): RequestLedger {
    return new RequestLedger(file, null);
  }

  /** Take the ledger for this process, before reading it. Throws if another process has it. */
  static open(file: string): RequestLedger {
    mkdirSync(dirname(file), { recursive: true });
    const lock = lockFile(`${file}.lock`);
    try {
      return new RequestLedger(file, lock);
    } catch (error) {
      lock.close();
      throw error;
    }
  }

  close(): void {
    this.lock?.close();
    this.lock = null;
  }

  /** Requests ever sent, whether or not they or their case were completed. */
  get sent(): number {
    return this.sentLines.length + this.unreadable;
  }

  get requests(): LedgerRequest[] {
    return this.sentLines.map(({ event: _, ...line }) => ({
      ...line,
      result: this.results.get(line.id) ?? null,
    }));
  }

  start(entry: Omit<SentLine, 'event' | 'at'>): void {
    this.append({ event: 'sent', at: new Date().toISOString(), ...entry });
  }

  finish(id: string, result: ApiRequest): void {
    this.append({ event: 'done', id, at: new Date().toISOString(), ...result });
  }

  private append(line: SentLine | DoneLine): void {
    if (!this.lock) throw new Error('The request ledger is not open for writing');
    // On disk before the request leaves.
    appendFileSync(this.file, `${JSON.stringify(line)}\n`, { flush: true });
    this.add(line);
  }

  private add(line: SentLine | DoneLine): void {
    if (line.event === 'sent') {
      this.sentLines.push(line);
      return;
    }
    const { event: _, id, at: __, ...result } = line;
    this.results.set(id, result);
  }
}

function parseLine(line: string): SentLine | DoneLine | null {
  try {
    const parsed = JSON.parse(line) as SentLine | DoneLine;
    return parsed.event === 'sent' || parsed.event === 'done' ? parsed : null;
  } catch {
    return null;
  }
}

const SQLITE_BUSY = 5;

/**
 * Lock a file through SQLite, which uses the locks of the operating system. The
 * system drops them when the process ends, even after `kill -9`, so there is
 * never a stale lock to detect or to delete.
 */
function lockFile(path: string): DatabaseSync {
  const sqlite = process.getBuiltinModule('node:sqlite');
  if (!sqlite) throw new Error('Not run: a paid evaluation needs Node.js 22.13 or newer');
  const database = new sqlite.DatabaseSync(path, { timeout: 0 });
  const failure = attempt(() => database.exec('BEGIN EXCLUSIVE'));
  if (!failure) return database;
  database.close();
  if (failure.errcode === SQLITE_BUSY)
    throw new Error(
      'Not run: another paid evaluation of this gateway is running. No request was sent.',
    );
  throw failure;
}

function attempt(action: () => void): (Error & { errcode?: number }) | null {
  try {
    action();
    return null;
  } catch (error) {
    return error as Error;
  }
}
