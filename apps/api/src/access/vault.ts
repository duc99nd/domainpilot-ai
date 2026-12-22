import { randomBytes } from 'node:crypto';
import { CallRefusedError, type ModelRoute } from '@careguide/ai';

/**
 * Credentials of visitors. They exist only in the memory of this process, for a short time,
 * and only a session's own requests can use them. A restart forgets them, which is intended:
 * the visitor connects again. JavaScript cannot promise to overwrite a string in memory, so
 * the interface tells visitors to revoke the credential at the provider when they are done.
 */
export interface VaultLimits {
  idleMs: number;
  absoluteMs: number;
  maxConnections: number;
}
export const DEFAULT_VAULT_LIMITS: VaultLimits = {
  idleMs: 15 * 60_000,
  absoluteMs: 30 * 60_000,
  maxConnections: 100,
};

export class Connection {
  readonly id = randomBytes(24).toString('base64url');
  version = 1;
  /** Chosen together with the spending limit; null until the visitor accepts the costs. */
  consent: { route: ModelRoute; maxCostNano: number } | null = null;
  /** Set after a failure that needs a new credential or a decision of the visitor. */
  blocked: string | null = null;
  /** No request before this moment, after a failure that may pass. */
  pausedUntil = 0;
  lastUsedAt: number;
  /** Private field: neither JSON nor a log line of this object can show it. */
  #credential: string | null;
  private readonly controller = new AbortController();

  constructor(
    readonly userId: string,
    readonly provider: string,
    readonly method: 'oauth' | 'manual',
    credential: string,
    readonly credentialLimitUsd: number | null,
    readonly createdAt: number,
  ) {
    this.#credential = credential;
    this.lastUsedAt = createdAt;
  }

  /** Fires when the credential is removed; running requests stop. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  credential(): string {
    if (this.#credential === null) throw new CallRefusedError('BYOK_NOT_CONNECTED');
    return this.#credential;
  }

  drop(): void {
    this.#credential = null;
    this.controller.abort();
  }
}

export class CredentialVault {
  private readonly connections = new Map<string, Connection>();
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly limits: VaultLimits = DEFAULT_VAULT_LIMITS,
    private readonly now: () => number = Date.now,
  ) {
    this.timer = setInterval(() => this.sweep(), 15_000);
    this.timer.unref();
  }

  /** A session has one connection at a time; a new one replaces and stops the old one. */
  open(input: {
    userId: string;
    provider: string;
    method: 'oauth' | 'manual';
    credential: string;
    credentialLimitUsd: number | null;
  }): Connection {
    this.sweep();
    this.closeFor(input.userId);
    if (this.connections.size >= this.limits.maxConnections) throw new CallRefusedError('AI_BUSY');
    const connection = new Connection(
      input.userId,
      input.provider,
      input.method,
      input.credential,
      input.credentialLimitUsd,
      this.now(),
    );
    this.connections.set(connection.id, connection);
    return connection;
  }

  /** The connection of a session. An id of another session is the same as a missing one. */
  find(userId: string, id?: string): Connection | null {
    this.sweep();
    for (const connection of this.connections.values())
      if (connection.userId === userId && (id === undefined || connection.id === id))
        return connection;
    return null;
  }

  touch(connection: Connection): void {
    connection.lastUsedAt = this.now();
  }

  expiry(connection: Connection): { idle: Date; absolute: Date } {
    const absolute = connection.createdAt + this.limits.absoluteMs;
    return {
      idle: new Date(Math.min(absolute, connection.lastUsedAt + this.limits.idleMs)),
      absolute: new Date(absolute),
    };
  }

  close(connection: Connection): void {
    connection.drop();
    this.connections.delete(connection.id);
  }

  closeFor(userId: string): void {
    for (const connection of [...this.connections.values()])
      if (connection.userId === userId) this.close(connection);
  }

  closeAll(): void {
    clearInterval(this.timer);
    for (const connection of [...this.connections.values()]) this.close(connection);
  }

  private sweep(): void {
    const now = this.now();
    for (const connection of [...this.connections.values()])
      if (this.expiry(connection).idle.getTime() <= now) this.close(connection);
  }
}
