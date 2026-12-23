import {
  CallRefusedError,
  PROVIDER_CATALOG,
  catalogProvider,
  catalogRoute,
  isPriceCurrent,
  nanoWithinUsd,
  usdFromNano,
  type CallResult,
  type CatalogProvider,
} from '@careguide/ai';
import type {
  AiConnectionInfo,
  AiErrorCode,
  AiProviderInfo,
  OAuthCallback,
} from '@careguide/shared';
import type { AppConfig } from '../config.js';
import type { Visitor } from './client.js';
import type { AiLedger } from './ledger.js';
import { OAuthTransactions } from './oauth.js';
import { maxCallNano, visitorLimitProblem } from './provider-limits.js';
import { verifyHuman, type Upstream } from './upstream.js';
import type { Connection, Consent, CredentialVault } from './vault.js';

const MINUTE = 60_000;
/** How long an answer of a provider about the limit of a visitor's key is relied on. */
const KEY_LIMIT_MAX_AGE_MS = 5 * MINUTE;

const refuse = (code: AiErrorCode, retryAfterMs: number | null = null) =>
  new CallRefusedError(code, retryAfterMs);

/** Connections of visitors to their own accounts: sign-in, consent, checks and failures. */
export class VisitorConnections {
  private readonly oauth: OAuthTransactions;
  /** The latest attempt of each session to connect. A disconnect or a newer one ends it. */
  private readonly connecting = new Map<string, symbol>();

  constructor(
    private readonly config: AppConfig,
    private readonly ledger: AiLedger,
    private readonly vault: CredentialVault,
    private readonly upstream: Upstream,
    private readonly now: () => Date,
  ) {
    this.oauth = new OAuthTransactions(10 * MINUTE, () => now().getTime());
  }

  /** Start a sign-in at the provider and return its address. */
  async connectStart(
    visitor: Visitor,
    input: { provider: string; turnstileToken?: string; returnTo: 'settings' | 'assistant' },
  ): Promise<string> {
    const provider = this.providerFor(input.provider, 'oauth');
    await verifyHuman(this.config, this.upstream, 'connect', input.turnstileToken);
    const transaction = this.oauth.begin({
      userId: visitor.userId,
      provider: provider.id,
      returnTo: input.returnTo,
    });
    if (!transaction) throw refuse('AI_BUSY');
    const url = new URL(this.upstream.resolve(provider.oauth!.authorizeUrl));
    url.search = new URLSearchParams({
      callback_url: this.callbackUrl(),
      code_challenge: transaction.challenge,
      code_challenge_method: 'S256',
      state: transaction.state,
      key_label: 'DomainPilot AI demo',
      // Suggestions that the visitor sees and can change at the provider.
      limit: '1',
      expiration: '1-hour',
    }).toString();
    return url.href;
  }

  /** Finish a sign-in. Returns the page to show; never throws, because a browser is waiting. */
  async connectCallback(
    visitor: Visitor,
    query: OAuthCallback | undefined,
  ): Promise<{ returnTo: 'settings' | 'assistant'; ok: boolean }> {
    const transaction = query && this.oauth.consume(query.state, visitor.userId);
    if (!transaction) return { returnTo: 'settings', ok: false };
    const { returnTo } = transaction;
    try {
      const provider = this.providerFor(transaction.provider, 'oauth');
      await this.openConnection(visitor.userId, provider, 'oauth', () =>
        this.upstream.exchangeCode(provider.oauth!.exchangeUrl, query.code, transaction.verifier),
      );
      return { returnTo, ok: true };
    } catch {
      return { returnTo, ok: false };
    }
  }

  async connectManual(visitor: Visitor, input: { provider: string; key: string }): Promise<void> {
    const provider = this.providerFor(input.provider, 'manual');
    await this.openConnection(visitor.userId, provider, 'manual', async () => input.key);
  }

  /** Check the credential again at the provider. Free of charge; no model is called. */
  async test(visitor: Visitor, connectionId: string): Promise<void> {
    const connection = this.connection(visitor.userId, connectionId);
    await this.checkCredential(connection);
    this.vault.touch(connection);
  }

  /** The visitor accepts the costs for one model, up to a limit. Only now can chat use it. */
  async consent(
    visitor: Visitor,
    input: { connectionId: string; model: string; maxCostUsd: number },
  ): Promise<void> {
    const connection = this.connection(visitor.userId, input.connectionId);
    if (connection.blocked) throw refuse(connection.blocked);
    const route = catalogRoute(connection.provider, input.model);
    if (!route) throw refuse('BYOK_METHOD_UNAVAILABLE');
    if (!isPriceCurrent(route, this.now())) throw refuse('AI_MODE_DISABLED');
    if (input.maxCostUsd > this.config.AI_BYOK_MAX_COST_USD) throw refuse('BYOK_SPENDING_LIMIT');
    const maxCostNano = nanoWithinUsd(input.maxCostUsd);
    const asked = Symbol();
    connection.asked = asked;
    await this.checkCredential(connection);
    const problem = this.limitProblem(connection, maxCostNano);
    if (problem) throw refuse(problem);
    // It may have been closed or refused while the provider was asked.
    this.connection(visitor.userId, connection.id);
    if (connection.blocked) throw refuse(connection.blocked);
    // A later choice wins, and so does a failure that the visitor has not seen yet.
    if (connection.asked !== asked) throw refuse(connection.review ?? 'BYOK_CONSENT_REQUIRED');
    connection.allow(route, maxCostNano);
    this.vault.touch(connection);
  }

  disconnect(visitor: Visitor): void {
    this.connecting.delete(visitor.userId);
    this.oauth.cancel(visitor.userId);
    this.vault.closeFor(visitor.userId);
  }

  /** The connection for a turn, with the consent that the whole turn relies on. */
  forTurn(
    userId: string,
    ref: { connectionId: string; version: number },
  ): { connection: Connection; consent: Consent } {
    if (!this.config.AI_BYOK_ENABLED) throw refuse('AI_MODE_DISABLED');
    const connection = this.connection(userId, ref.connectionId);
    const { consent } = connection;
    if (connection.blocked) throw refuse(connection.blocked);
    if (!consent) throw refuse(connection.review ?? 'BYOK_CONSENT_REQUIRED');
    if (ref.version !== consent.version) throw refuse('AI_CONVERSATION_MODE');
    const wait = connection.pausedUntil - this.now().getTime();
    if (wait > 0) throw refuse('AI_PAUSED', wait);
    if (!isPriceCurrent(consent.route, this.now())) throw refuse('AI_MODE_DISABLED');
    return { connection, consent };
  }

  /** The limit at the provider must cover a request; asks again when the answer is old. */
  async assertLimit(connection: Connection, consent: Consent): Promise<void> {
    if (connection.limit.at + KEY_LIMIT_MAX_AGE_MS < this.now().getTime())
      await this.checkCredential(connection);
    const problem = this.limitProblem(connection, maxCallNano(consent.route));
    if (problem) throw refuse(problem);
  }

  /** A failure of a visitor's connection concerns that connection only. */
  react(connection: Connection, result: CallResult): void {
    if (result.kind === 'metered') {
      if (result.breach) connection.block('BYOK_COST_UNEXPECTED');
      return;
    }
    switch (result.reason) {
      // About this message and not about the connection: stopped by the visitor, who sees that
      // the highest amount is counted for it, or refused because of its content.
      case 'cancelled':
      case 'forbidden':
        return;
      case 'auth':
        return connection.block('BYOK_CREDENTIAL_REJECTED');
      case 'payment':
        return connection.block('BYOK_PROVIDER_LIMIT');
      case 'model_mismatch':
        return connection.block('BYOK_COST_UNEXPECTED');
      case 'rate_limit':
      case 'rejected':
        connection.pausedUntil = this.now().getTime() + (result.retryAfterMs ?? 30_000);
        return;
      // It may have been charged. The visitor looks at the amount and decides whether to go on.
      case 'timeout':
      case 'network':
      case 'server':
      case 'missing_usage':
        connection.suspend('BYOK_COST_UNKNOWN');
    }
  }

  /** Ask the provider about the key and its limit again. A refused key is dropped at once. */
  private async checkCredential(connection: Connection): Promise<void> {
    const { keyCheckUrl } = catalogProvider(connection.provider)!;
    try {
      const value = await this.upstream.checkKey(keyCheckUrl, connection.credential());
      connection.limit = { value, at: this.now().getTime() };
    } catch (error) {
      if (error instanceof CallRefusedError && error.code === 'BYOK_CREDENTIAL_REJECTED')
        this.vault.close(connection);
      throw error;
    }
  }

  private limitProblem(connection: Connection, nano: number): AiErrorCode | null {
    // `providers()` offers one that reports no limit only if the owner has allowed that.
    if (!catalogProvider(connection.provider)!.reportsLimit) return null;
    return visitorLimitProblem(connection.limit.value, { nano, now: this.now().getTime() });
  }

  private async openConnection(
    userId: string,
    provider: CatalogProvider,
    method: 'oauth' | 'manual',
    obtain: () => Promise<string>,
  ): Promise<void> {
    const attempt = Symbol();
    this.connecting.set(userId, attempt);
    try {
      const credential = await obtain();
      const limit = await this.upstream.checkKey(provider.keyCheckUrl, credential);
      if (this.connecting.get(userId) !== attempt) throw refuse('BYOK_NOT_CONNECTED');
      this.vault.open({ userId, provider: provider.id, method, credential, limit });
    } finally {
      if (this.connecting.get(userId) === attempt) this.connecting.delete(userId);
    }
  }

  private connection(userId: string, id: string): Connection {
    const connection = this.vault.find(userId, id);
    if (!connection) throw refuse('BYOK_NOT_CONNECTED');
    return connection;
  }

  async info(userId: string): Promise<AiConnectionInfo | null> {
    const connection = this.vault.find(userId);
    if (!connection) return null;
    const usage = await this.ledger.connectionUsage(connection.id);
    const { idle, absolute } = this.vault.expiry(connection);
    const limit = connection.limit.value;
    return {
      id: connection.id,
      version: connection.version,
      provider: connection.provider,
      method: connection.method,
      state: connection.blocked ? 'blocked' : connection.consent ? 'active' : 'connected',
      blockedReason: connection.blocked ?? connection.review,
      model: connection.consent?.route.model ?? null,
      maxCostUsd: usdFromNano(connection.consent?.maxCostNano ?? 0),
      idleExpiresAt: idle.toISOString(),
      expiresAt: absolute.toISOString(),
      usage: {
        calls: usage.calls,
        callLimit: this.config.AI_BYOK_CALLS_PER_CONNECTION,
        reservedUsd: usdFromNano(usage.spentNano),
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        unknownCalls: usage.unknownCalls,
      },
      credentialLimit: limit && {
        limitUsd: usdFromNano(limit.limitNano),
        remainingUsd: usdFromNano(limit.remainingNano),
        reset: limit.reset,
      },
    };
  }

  providers(): AiProviderInfo[] {
    const now = this.now();
    return PROVIDER_CATALOG.filter(
      (p) => p.reportsLimit || this.config.AI_BYOK_WITHOUT_PROVIDER_LIMIT,
    )
      .map((p) => ({
        id: p.id,
        label: p.label,
        methods: [
          ...(p.oauth ? (['oauth'] as const) : []),
          ...(this.config.AI_BYOK_MANUAL_KEYS ? (['manual'] as const) : []),
        ],
        models: p.models
          .filter((m) => isPriceCurrent(catalogRoute(p.id, m.id)!, now))
          .map((m) => ({ id: m.id, label: m.label, ...m.price })),
        revokeUrl: p.revokeUrl,
        priceSource: p.priceSource,
        priceReviewedOn: p.priceReviewedOn,
      }))
      .filter((p) => p.methods.length > 0 && p.models.length > 0);
  }

  private providerFor(id: string, method: 'oauth' | 'manual'): CatalogProvider {
    if (!this.config.AI_BYOK_ENABLED) throw refuse('AI_MODE_DISABLED');
    if (!this.providers().some((p) => p.id === id && p.methods.includes(method)))
      throw refuse('BYOK_METHOD_UNAVAILABLE');
    return catalogProvider(id)!;
  }

  private callbackUrl(): string {
    return `${this.config.WEB_ORIGIN}/api/ai/byok/callback`;
  }
}
