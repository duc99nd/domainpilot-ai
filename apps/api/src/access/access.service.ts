import { createHash } from 'node:crypto';
import {
  CallRefusedError,
  DEFAULT_CALL_LIMITS,
  MockProvider,
  PROVIDER_CATALOG,
  catalogRoute,
  createExternalProvider,
  isPriceCurrent,
  maxRequestBytes,
  nanoPerToken,
  parseGatewayUrl,
  usdFromNano,
  worstCaseNano,
  type CallGate,
  type CallResult,
  type CatalogProvider,
  type ModelRoute,
  type TurnExecutionContext,
} from '@careguide/ai';
import type { Database } from '@careguide/database';
import type {
  AiConnectionInfo,
  AiErrorCode,
  AiProviderInfo,
  AiStatus,
  AiTurnMeta,
  ChatRequest,
} from '@careguide/shared';
import type { AppConfig } from '../config.js';
import { csrfToken, type ClientId } from './client.js';
import { AiLedger, type AccessLimits, type AdmittedTurn } from './ledger.js';
import { OAuthTransactions } from './oauth.js';
import { Upstream } from './upstream.js';
import { CredentialVault, type Connection } from './vault.js';

const MINUTE = 60_000;
/** Longest time a paid turn may take. The lease outlives it, so a crash frees the slot. */
const TURN_DEADLINE_MS = 60_000;

const refuse = (code: AiErrorCode, retryAfterMs: number | null = null) =>
  new CallRefusedError(code, retryAfterMs);

export interface Visitor {
  userId: string;
  client: ClientId;
}

/** A turn that may start. `end` must be called, whatever happens to the turn. */
export interface StartedTurn {
  execution: TurnExecutionContext;
  signal: AbortSignal | undefined;
  end(): Promise<void>;
}

/** The owner's route, built from the configuration once. */
function sponsoredRoute(config: AppConfig): ModelRoute | null {
  if (!config.AI_SPONSORED_ENABLED) return null;
  const model = config.SPONSORED_MODEL!;
  if (config.SPONSORED_PROVIDER === 'openrouter') return catalogRoute('openrouter', model);
  const base = parseGatewayUrl(config.SPONSORED_BASE_URL).href.replace(/\/$/, '');
  return Object.freeze({
    provider: 'gateway',
    model,
    label: model,
    chatUrl: `${base}/chat/completions`,
    outputLimitField: 'max_tokens' as const,
    reportsCost: false,
    body: {},
    inputNanoPerToken: nanoPerToken(config.SPONSORED_INPUT_USD_PER_MTOK!),
    outputNanoPerToken: nanoPerToken(config.SPONSORED_OUTPUT_USD_PER_MTOK!),
    priceReviewedOn: config.SPONSORED_PRICE_REVIEWED_ON!,
  });
}

const maxCallNano = (route: ModelRoute) =>
  worstCaseNano(route, maxRequestBytes(DEFAULT_CALL_LIMITS.maxInputTokens));

export function accessLimits(config: AppConfig): AccessLimits {
  const route = sponsoredRoute(config);
  return {
    turnsPerInvitation: config.AI_SPONSORED_TURNS,
    grantMs: config.AI_SPONSORED_MINUTES * MINUTE,
    callsPerTurn: DEFAULT_CALL_LIMITS.maxCallsPerTurn,
    ownerTurnsPerIpDay: config.AI_SPONSORED_TURNS_PER_IP_DAY,
    ownerCallsPerDay: config.AI_SPONSORED_CALLS_PER_DAY,
    ownerCallsPerMonth: config.AI_SPONSORED_CALLS_PER_MONTH,
    ownerBudgetNano: Math.floor(config.SPONSORED_MONTHLY_BUDGET_USD * 1e9),
    ownerMaxCallNano: route ? maxCallNano(route) : 0,
    visitorCallsPerConnection: config.AI_BYOK_CALLS_PER_CONNECTION,
    visitorCallsPerSessionDay: config.AI_BYOK_CALLS_PER_DAY,
    visitorCallsPerIpDay: config.AI_BYOK_CALLS_PER_DAY,
    activeTurnsPerSession: 1,
    activeTurns: 2,
    leaseMs: TURN_DEADLINE_MS + 30_000,
  };
}

/** The three AI modes: what is available, who pays, and one execution context per turn. */
export class AiAccess {
  private readonly route: ModelRoute | null;
  private readonly oauth: OAuthTransactions;
  private readonly now: () => Date;
  /** Result of the last check that the owner's key has a spending limit at the provider. */
  private hardCap: { ok: boolean; until: number } | null = null;

  constructor(
    private readonly config: AppConfig,
    readonly ledger: AiLedger,
    private readonly vault: CredentialVault,
    private readonly upstream: Upstream,
    now: () => Date = () => new Date(),
  ) {
    this.now = now;
    this.route = sponsoredRoute(config);
    this.oauth = new OAuthTransactions(10 * MINUTE, () => now().getTime());
  }

  static create(config: AppConfig, db: Database): AiAccess {
    return new AiAccess(
      config,
      new AiLedger(db, accessLimits(config)),
      new CredentialVault(),
      new Upstream(config.AI_TEST_UPSTREAM),
    );
  }

  onModuleDestroy(): void {
    this.vault.closeAll();
  }

  async status(visitor: Visitor): Promise<AiStatus> {
    const { config } = this;
    const { userId } = visitor;
    const rules = new MockProvider();
    const input = { userId, ipId: visitor.client.ipId };
    const unavailable = (error: unknown) => (error as CallRefusedError).code as AiErrorCode;

    let sponsored: AiStatus['sponsored'] = {
      enabled: false,
      reason: 'AI_MODE_DISABLED',
      model: null,
      grant: null,
    };
    if (this.route) {
      const { grant, reason } = await this.ledger
        .ownerStatus(input)
        .catch((error: unknown) => ({ grant: null, reason: unavailable(error) }));
      sponsored = {
        enabled: true,
        reason: (this.knownSponsorProblem() ?? reason) as AiErrorCode | null,
        model: this.route.label,
        grant: grant && {
          state: grant.state,
          turnsLeft: grant.turnsLeft,
          turnLimit: grant.turnLimit,
          expiresAt: grant.expiresAt.toISOString(),
        },
      };
    }

    let byokReason: AiErrorCode | null = 'AI_MODE_DISABLED';
    let connection: AiConnectionInfo | null = null;
    if (config.AI_BYOK_ENABLED) {
      byokReason = (await this.ledger
        .visitorStatus(input)
        .catch(unavailable)) as AiErrorCode | null;
      connection = await this.connectionInfo(userId).catch(() => null);
    }
    return {
      csrfToken: csrfToken(userId, config.SESSION_SECRET),
      now: this.now().toISOString(),
      demo: { provider: rules.name, model: rules.model, mock: true },
      sponsored,
      byok: {
        enabled: config.AI_BYOK_ENABLED,
        reason: byokReason,
        providers: config.AI_BYOK_ENABLED ? this.providers() : [],
        connection,
        limits: {
          callsPerConnection: config.AI_BYOK_CALLS_PER_CONNECTION,
          callsPerDay: config.AI_BYOK_CALLS_PER_DAY,
          maxCostCeilingUsd: config.AI_BYOK_MAX_COST_USD,
        },
      },
      turnstileSiteKey: config.TURNSTILE_SITE_KEY ?? null,
      limits: {
        turnMinutes: config.AI_SPONSORED_MINUTES,
        turnsPerInvitation: config.AI_SPONSORED_TURNS,
        callsPerTurn: DEFAULT_CALL_LIMITS.maxCallsPerTurn,
      },
    };
  }

  async redeem(visitor: Visitor, code: string, turnstileToken?: string): Promise<void> {
    const problem = await this.sponsorProblem();
    if (problem) throw refuse(problem === 'AI_MODE_DISABLED' ? problem : 'INVITATION_UNAVAILABLE');
    await this.verifyHuman('redeem', turnstileToken);
    await this.ledger.redeem({ code, userId: visitor.userId, ipId: visitor.client.ipId });
  }

  /** Start a sign-in at the provider and return its address. */
  async connectStart(
    visitor: Visitor,
    input: { provider: string; turnstileToken?: string; returnTo: 'settings' | 'assistant' },
  ): Promise<string> {
    const provider = this.providerFor(input.provider, 'oauth');
    await this.verifyHuman('connect', input.turnstileToken);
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
    query: { code?: unknown; state?: unknown },
  ): Promise<{ returnTo: 'settings' | 'assistant'; ok: boolean }> {
    const transaction = this.oauth.consume(query.state, visitor.userId);
    if (!transaction) return { returnTo: 'settings', ok: false };
    const { returnTo } = transaction;
    try {
      if (typeof query.code !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(query.code))
        return { returnTo, ok: false };
      const provider = this.providerFor(transaction.provider, 'oauth');
      const credential = await this.upstream.exchangeCode(
        provider.oauth!.exchangeUrl,
        query.code,
        transaction.verifier,
      );
      await this.openConnection(visitor.userId, provider, 'oauth', credential);
      return { returnTo, ok: true };
    } catch {
      return { returnTo, ok: false };
    }
  }

  async connectManual(visitor: Visitor, input: { provider: string; key: string }): Promise<void> {
    const provider = this.providerFor(input.provider, 'manual');
    await this.openConnection(visitor.userId, provider, 'manual', input.key);
  }

  /** Check the credential again at the provider. Free of charge; no model is called. */
  async test(visitor: Visitor, connectionId: string): Promise<void> {
    const connection = this.connection(visitor.userId, connectionId);
    const provider = this.catalogEntry(connection.provider);
    try {
      await this.upstream.checkKey(provider.keyCheckUrl, connection.credential());
      this.vault.touch(connection);
    } catch (error) {
      if (error instanceof CallRefusedError && error.code === 'BYOK_CREDENTIAL_REJECTED')
        this.vault.close(connection);
      throw error;
    }
  }

  /** The visitor accepts the costs for one model, up to a limit. Only now can chat use it. */
  consent(
    visitor: Visitor,
    input: { connectionId: string; model: string; maxCostUsd: number },
  ): void {
    const connection = this.connection(visitor.userId, input.connectionId);
    if (connection.blocked) throw refuse(connection.blocked as AiErrorCode);
    const route = catalogRoute(connection.provider, input.model);
    if (!route) throw refuse('BYOK_METHOD_UNAVAILABLE');
    if (!isPriceCurrent(route, this.now())) throw refuse('AI_MODE_DISABLED');
    if (input.maxCostUsd > this.config.AI_BYOK_MAX_COST_USD) throw refuse('BYOK_SPENDING_LIMIT');
    // Another model is another context: older conversations stay with the old version.
    if (connection.consent) connection.version += 1;
    connection.consent = { route, maxCostNano: Math.floor(input.maxCostUsd * 1e9) };
    this.vault.touch(connection);
  }

  disconnect(visitor: Visitor): void {
    this.vault.closeFor(visitor.userId);
  }

  /**
   * Decide who pays for a chat request, before anything is stored or streamed. The browser
   * names a mode and, for its own connection, an opaque id; everything else comes from here.
   */
  async begin(
    visitor: Visitor,
    request: ChatRequest,
    checkConversation: (route: string) => Promise<unknown>,
  ): Promise<StartedTurn | null> {
    const { ai } = request;
    if (!ai || ai.mode === 'demo') return null;
    const { userId } = visitor;

    let route: ModelRoute;
    let conversationRoute: string;
    let credential: () => string;
    let connection: Connection | null = null;
    if (ai.mode === 'sponsored') {
      const problem = await this.sponsorProblem();
      if (problem) throw refuse(problem);
      const { grant } = await this.ledger.ownerStatus({ userId, ipId: visitor.client.ipId });
      if (!grant) throw refuse('GRANT_REQUIRED');
      route = this.route!;
      conversationRoute = `sponsored:${grant.id}:${route.provider}:${route.model}`;
      credential = () => this.config.SPONSORED_API_KEY!;
    } else {
      if (!this.config.AI_BYOK_ENABLED) throw refuse('AI_MODE_DISABLED');
      connection = this.connection(userId, ai.connectionId);
      if (connection.blocked) throw refuse(connection.blocked as AiErrorCode);
      if (!connection.consent) throw refuse('BYOK_CONSENT_REQUIRED');
      if (ai.version !== connection.version) throw refuse('AI_CONVERSATION_MODE');
      const wait = connection.pausedUntil - this.now().getTime();
      if (wait > 0) throw refuse('AI_PAUSED', wait);
      ({ route } = connection.consent);
      if (!isPriceCurrent(route, this.now())) throw refuse('AI_MODE_DISABLED');
      conversationRoute = `byok:${connection.id}:${connection.version}:${route.provider}:${route.model}`;
      const own = connection;
      credential = () => own.credential();
    }
    await checkConversation(conversationRoute);

    const payer = ai.mode === 'sponsored' ? ('owner' as const) : ('visitor' as const);
    // A button never reaches a model, so it needs no permission and costs no turn.
    if (request.action)
      return {
        execution: {
          provider: new MockProvider(),
          route: conversationRoute,
          timeoutMs: this.config.AI_CALL_TIMEOUT_MS,
          refused: () => null,
          meta: () => ({ mode: ai.mode, payer: 'none', calls: 0, costUsd: 0 }),
        },
        signal: connection?.signal,
        end: () => Promise.resolve(),
      };

    const turn = await this.ledger.admit({
      userId,
      clientTurnId: ai.turnId,
      inputDigest: digest(request),
      ipId: visitor.client.ipId,
      payer,
      ...(connection
        ? {
            connection: {
              id: connection.id,
              maxCostNano: connection.consent!.maxCostNano,
              // Checked again with the real size of the request, right before it is sent.
              nextCallNano: worstCaseNano(route, 0),
            },
          }
        : {}),
    });
    try {
      if (connection) this.vault.touch(connection);
      const { provider, transport } = await createExternalProvider({
        route,
        gate: this.gate(turn, route, connection),
        credential,
        timeoutMs: this.config.AI_CALL_TIMEOUT_MS,
        resolve: this.upstream.resolve,
      });
      return {
        execution: {
          provider,
          route: conversationRoute,
          timeoutMs: this.config.AI_CALL_TIMEOUT_MS,
          // Too long for the model is not a reason to fail: the rules answer, and say so.
          refused: () =>
            transport.sent === 0 && !transport.isTooLarge() ? transport.refusal : null,
          meta: (): AiTurnMeta => ({
            mode: ai.mode,
            payer: transport.sent > 0 ? payer : 'none',
            calls: transport.sent,
            costUsd: transport.costNano === null ? null : usdFromNano(transport.costNano),
          }),
        },
        signal: AbortSignal.any([
          AbortSignal.timeout(TURN_DEADLINE_MS),
          ...(connection ? [connection.signal] : []),
        ]),
        end: () => this.ledger.endTurn(turn.id),
      };
    } catch (error) {
      await this.ledger.endTurn(turn.id);
      throw error;
    }
  }

  private gate(turn: AdmittedTurn, route: ModelRoute, connection: Connection | null): CallGate {
    return {
      reserve: async ({ reserveNano }) => {
        if (connection?.blocked) throw refuse(connection.blocked as AiErrorCode);
        if (!isPriceCurrent(route, this.now())) throw refuse('AI_MODE_DISABLED');
        return this.ledger.reserve(turn, {
          reserveNano,
          provider: route.provider,
          model: route.model,
        });
      },
      release: (ticket) => this.ledger.release(ticket),
      settle: async (ticket, result) => {
        if (connection) this.reactTo(connection, result);
        await this.ledger.settle(ticket, result);
      },
    };
  }

  /** A failure of a visitor's credential concerns that credential only. */
  private reactTo(connection: Connection, result: CallResult): void {
    if (result.kind === 'metered') return;
    switch (result.reason) {
      case 'cancelled':
        return;
      case 'auth':
      case 'payment':
        connection.blocked = 'BYOK_CREDENTIAL_REJECTED';
        return;
      // What was spent, or by which model, is not known: go on only with a new connection.
      case 'missing_usage':
      case 'model_mismatch':
        connection.blocked = 'BYOK_NOT_CONNECTED';
        return;
      default:
        connection.pausedUntil = this.now().getTime() + (result.retryAfterMs ?? 30_000);
    }
  }

  private async openConnection(
    userId: string,
    provider: CatalogProvider,
    method: 'oauth' | 'manual',
    credential: string,
  ): Promise<void> {
    const { limitUsd } = await this.upstream.checkKey(provider.keyCheckUrl, credential);
    this.vault.open({
      userId,
      provider: provider.id,
      method,
      credential,
      credentialLimitUsd: limitUsd,
    });
  }

  private connection(userId: string, id: string): Connection {
    const connection = this.vault.find(userId, id);
    if (!connection) throw refuse('BYOK_NOT_CONNECTED');
    return connection;
  }

  private async connectionInfo(userId: string): Promise<AiConnectionInfo | null> {
    const connection = this.vault.find(userId);
    if (!connection) return null;
    const usage = await this.ledger.connectionUsage(connection.id);
    const { idle, absolute } = this.vault.expiry(connection);
    return {
      id: connection.id,
      version: connection.version,
      provider: connection.provider,
      method: connection.method,
      state: connection.blocked ? 'blocked' : connection.consent ? 'active' : 'connected',
      blockedReason: connection.blocked as AiErrorCode | null,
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
      credentialLimitUsd: connection.credentialLimitUsd,
    };
  }

  private providers(): AiProviderInfo[] {
    const now = this.now();
    return PROVIDER_CATALOG.map((p) => ({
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
    })).filter((p) => p.methods.length > 0 && p.models.length > 0);
  }

  private catalogEntry(id: string): CatalogProvider {
    const provider = PROVIDER_CATALOG.find((p) => p.id === id);
    if (!provider) throw refuse('BYOK_METHOD_UNAVAILABLE');
    return provider;
  }

  private providerFor(id: string, method: 'oauth' | 'manual'): CatalogProvider {
    if (!this.config.AI_BYOK_ENABLED) throw refuse('AI_MODE_DISABLED');
    if (!this.providers().some((p) => p.id === id && p.methods.includes(method)))
      throw refuse('BYOK_METHOD_UNAVAILABLE');
    return this.catalogEntry(id);
  }

  private callbackUrl(): string {
    return `${this.config.WEB_ORIGIN}/api/ai/byok/callback`;
  }

  private async verifyHuman(action: string, token: string | undefined): Promise<void> {
    const secret = this.config.TURNSTILE_SECRET_KEY;
    // `loadConfig` demands the secret in public mode.
    if (!secret) return;
    await this.upstream.verifyTurnstile({
      secret,
      token,
      action,
      hostname: new URL(this.config.WEB_ORIGIN).hostname,
    });
  }

  /** Why the owner's route must not be used, apart from the limits in the ledger. */
  private async sponsorProblem(): Promise<AiErrorCode | null> {
    if (!this.route || !isPriceCurrent(this.route, this.now())) return 'AI_MODE_DISABLED';
    return (await this.hasHardCap()) ? null : 'AI_MODE_DISABLED';
  }

  /** The same for the interface, from what is known: looking at a page contacts nobody. */
  private knownSponsorProblem(): AiErrorCode | null {
    const usable =
      this.route !== null &&
      isPriceCurrent(this.route, this.now()) &&
      (this.config.SPONSORED_PROVIDER === 'gateway'
        ? this.config.SPONSORED_HARD_CAP_CONFIRMED
        : this.hardCap?.ok !== false);
    return usable ? null : 'AI_MODE_DISABLED';
  }

  /**
   * The limits of this program are not enough on their own: the provider must also stop at an
   * amount. OpenRouter states the limit of a key; for a gateway the owner has to confirm it.
   */
  private async hasHardCap(): Promise<boolean> {
    if (this.config.SPONSORED_PROVIDER === 'gateway')
      return this.config.SPONSORED_HARD_CAP_CONFIRMED;
    const now = this.now().getTime();
    if (this.hardCap && this.hardCap.until > now) return this.hardCap.ok;
    const { keyCheckUrl } = this.catalogEntry('openrouter');
    const ok = await this.upstream
      .checkKey(keyCheckUrl, this.config.SPONSORED_API_KEY!)
      .then(({ limitUsd }) => limitUsd !== null)
      .catch(() => false);
    this.hardCap = { ok, until: now + (ok ? 10 : 1) * MINUTE };
    return ok;
  }
}

/** Identifies what was submitted, so that a repeated id with other input is noticed. */
function digest({ conversationId, domain, locale, text }: ChatRequest): string {
  return createHash('sha256')
    .update(JSON.stringify([conversationId, domain ?? null, locale, text]))
    .digest('hex');
}
