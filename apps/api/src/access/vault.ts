import { randomBytes } from 'node:crypto';
import { CallRefusedError, type ModelRoute } from '@careguide/ai';
import type { AiErrorCode } from '@careguide/shared';
import type { KeyLimit } from './provider-limits.js';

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

/**
 * What the visitor agreed to, once and for all: another model or amount is another consent.
 * A turn keeps the one it started with, and may send requests only while it is the current one.
 */
export interface Consent {
  readonly version: number;
  readonly route: ModelRoute;
  readonly maxCostNano: number;
  /** Fires when the consent is replaced or the connection ends; running requests stop. */
  readonly signal: AbortSignal;
}

/** What the provider said about the spending limit of the credential, and when. */
interface CheckedLimit {
  value: KeyLimit | null;
  at: number;
}

export class Connection {
  readonly id = randomBytes(24).toString('base64url');
  /** Null until the visitor accepts the costs, and again when they have to look at them. */
  consent: Consent | null = null;
  /** Why this connection cannot be used any more, whatever the visitor accepts. */
  blocked: AiErrorCode | null = null;
  /** Why the consent has to be given again. */
  review: AiErrorCode | null = null;
  /** The consent that is being checked at the provider. A later event makes it void. */
  asked: symbol | null = null;
  /** No request before this moment, after a failure that may pass. */
  pausedUntil = 0;
  lastUsedAt: number;
  /** Private field: neither JSON nor a log line of this object can show it. */
  #credential: string | null;
  #consents = 0;
  #controller = new AbortController();

  constructor(
    readonly userId: string,
    readonly provider: string,
    readonly method: 'oauth' | 'manual',
    credential: string,
    public limit: CheckedLimit,
    readonly createdAt: number,
  ) {
    this.#credential = credential;
    this.lastUsedAt = createdAt;
  }

  /** Version of the current consent, or of the one that is still to be given. */
  get version(): number {
    return this.consent?.version ?? this.#consents + 1;
  }

  credential(): string {
    if (this.#credential === null) throw new CallRefusedError(this.blocked ?? 'BYOK_NOT_CONNECTED');
    return this.#credential;
  }

  /** Accept the costs of one model. Work that relies on an earlier consent is cancelled. */
  allow(route: ModelRoute, maxCostNano: number): void {
    this.#controller.abort();
    this.#controller = new AbortController();
    this.#consents += 1;
    this.asked = null;
    this.review = null;
    this.consent = Object.freeze({
      version: this.#consents,
      route,
      maxCostNano,
      signal: this.#controller.signal,
    });
  }

  /**
   * Take the consent back until the visitor has seen what happened. The turn that found the
   * problem can still finish its reply without a model, so its signal does not fire.
   */
  suspend(reason: AiErrorCode): void {
    this.consent = null;
    this.asked = null;
    this.review = reason;
  }

  /** No further request with this connection. Its credential has no use any more and is dropped. */
  block(reason: AiErrorCode): void {
    this.consent = null;
    this.blocked = reason;
    this.#credential = null;
  }

  drop(): void {
    this.#credential = null;
    this.consent = null;
    this.#controller.abort();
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
    limit: KeyLimit | null;
  }): Connection {
    this.sweep();
    this.closeFor(input.userId);
    if (this.connections.size >= this.limits.maxConnections) throw new CallRefusedError('AI_BUSY');
    const now = this.now();
    const connection = new Connection(
      input.userId,
      input.provider,
      input.method,
      input.credential,
      { value: input.limit, at: now },
      now,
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

  /**
   * The credential for one request of a turn. Asked right before the request leaves, because
   * the connection may have expired or changed since the turn started.
   */
  use(connection: Connection, consent: Consent): string {
    this.sweep();
    if (!this.connections.has(connection.id)) throw new CallRefusedError('BYOK_NOT_CONNECTED');
    if (connection.blocked) throw new CallRefusedError(connection.blocked);
    if (connection.consent !== consent)
      throw new CallRefusedError(connection.review ?? 'AI_CONVERSATION_MODE');
    return connection.credential();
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
