import { createHash } from 'node:crypto';
import {
  CallRefusedError,
  DEFAULT_CALL_LIMITS,
  MockProvider,
  createExternalProvider,
  isPriceCurrent,
  nanoWithinUsd,
  usdFromNano,
  worstCaseNano,
  type CallGate,
  type ModelRoute,
  type TurnExecutionContext,
} from '@careguide/ai';
import type { Database } from '@careguide/database';
import type {
  AiConnectionInfo,
  AiErrorCode,
  AiStatus,
  AiTurnMeta,
  ChatRequest,
} from '@careguide/shared';
import type { AppConfig } from '../config.js';
import { csrfToken, type Visitor } from './client.js';
import { AiLedger, type AccessLimits, type AdmittedTurn } from './ledger.js';
import { VisitorConnections } from './connections.js';
import { LedgerOutbox } from './outbox.js';
import { maxCallNano } from './provider-limits.js';
import { SponsorPolicy, sponsoredRoute } from './sponsor.js';
import { Upstream, verifyHuman } from './upstream.js';
import { CredentialVault, type Connection, type Consent } from './vault.js';

const MINUTE = 60_000;
/** Longest time a paid turn may take. The lease outlives it, so a crash frees the slot. */
const TURN_DEADLINE_MS = 60_000;

const refuse = (code: AiErrorCode, retryAfterMs: number | null = null) =>
  new CallRefusedError(code, retryAfterMs);

/** A turn that may start. `end` must be called, whatever happens to the turn. */
export interface StartedTurn {
  execution: TurnExecutionContext;
  signal: AbortSignal | undefined;
  end(): Promise<void>;
}

export function accessLimits(config: AppConfig): AccessLimits {
  const route = sponsoredRoute(config);
  return {
    turnsPerInvitation: config.AI_SPONSORED_TURNS,
    grantMs: config.AI_SPONSORED_MINUTES * MINUTE,
    callsPerTurn: DEFAULT_CALL_LIMITS.maxCallsPerTurn,
    ownerTurnsPerIpDay: config.AI_SPONSORED_TURNS_PER_IP_DAY,
    ownerCallsPerDay: config.AI_SPONSORED_CALLS_PER_DAY,
    ownerCallsPerMonth: config.AI_SPONSORED_CALLS_PER_MONTH,
    ownerBudgetNano: nanoWithinUsd(config.SPONSORED_MONTHLY_BUDGET_USD),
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
  readonly connections: VisitorConnections;
  private readonly sponsor: SponsorPolicy;
  private readonly now: () => Date;
  private readonly outbox = new LedgerOutbox();

  constructor(
    private readonly config: AppConfig,
    readonly ledger: AiLedger,
    private readonly vault: CredentialVault,
    private readonly upstream: Upstream,
    now: () => Date = () => new Date(),
  ) {
    this.now = now;
    this.sponsor = new SponsorPolicy(config, upstream, now);
    this.connections = new VisitorConnections(config, ledger, vault, upstream, now);
  }

  static create(config: AppConfig, db: Database): AiAccess {
    return new AiAccess(
      config,
      new AiLedger(db, accessLimits(config)),
      new CredentialVault(),
      new Upstream(config.AI_TEST_UPSTREAM),
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.vault.closeAll();
    await this.outbox.flushAll();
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
    if (this.sponsor.route) {
      const { grant, reason } = await this.ledger
        .ownerStatus(input)
        .catch((error: unknown) => ({ grant: null, reason: unavailable(error) }));
      sponsored = {
        enabled: true,
        reason: (this.sponsor.knownProblem() ?? reason) as AiErrorCode | null,
        model: this.sponsor.route.label,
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
      connection = await this.connections.info(userId).catch(() => null);
    }
    return {
      csrfToken: csrfToken(userId, config.SESSION_SECRET),
      now: this.now().toISOString(),
      demo: { provider: rules.name, model: rules.model, mock: true },
      sponsored,
      byok: {
        enabled: config.AI_BYOK_ENABLED,
        reason: byokReason,
        providers: config.AI_BYOK_ENABLED ? this.connections.providers() : [],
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
    const problem = await this.sponsor.problem(this.config.AI_SPONSORED_TURNS);
    if (problem) throw refuse(problem === 'AI_MODE_DISABLED' ? problem : 'INVITATION_UNAVAILABLE');
    await verifyHuman(this.config, this.upstream, 'redeem', turnstileToken);
    await this.ledger.redeem({ code, userId: visitor.userId, ipId: visitor.client.ipId });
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
    let own: { connection: Connection; consent: Consent } | null = null;
    if (ai.mode === 'sponsored') {
      await this.outbox.flush('owner');
      const problem = await this.sponsor.problem(1);
      if (problem) throw refuse(problem);
      const { grant } = await this.ledger.ownerStatus({ userId, ipId: visitor.client.ipId });
      if (!grant) throw refuse('GRANT_REQUIRED');
      route = this.sponsor.route!;
      conversationRoute = `sponsored:${grant.id}:${route.provider}:${route.model}`;
      credential = () => this.config.SPONSORED_API_KEY!;
    } else {
      own = this.connections.forTurn(userId, ai);
      const { connection, consent } = own;
      ({ route } = consent);
      await this.outbox.flush(connection.id);
      await this.connections.assertLimit(connection, consent);
      conversationRoute = `byok:${connection.id}:${consent.version}:${route.provider}:${route.model}`;
      credential = () => this.vault.use(connection, consent);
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
        signal: own?.consent.signal,
        end: () => Promise.resolve(),
      };

    const turn = await this.ledger.admit({
      userId,
      clientTurnId: ai.turnId,
      inputDigest: digest(request),
      ipId: visitor.client.ipId,
      payer,
      ...(own
        ? {
            connection: {
              id: own.connection.id,
              maxCostNano: own.consent.maxCostNano,
              // Checked again with the real size of the request, right before it is sent.
              nextCallNano: worstCaseNano(route, 0),
            },
          }
        : {}),
    });
    try {
      if (own) {
        credential();
        this.vault.touch(own.connection);
      }
      const { provider, transport } = await createExternalProvider({
        route,
        gate: this.gate(turn, route, own),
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
          ...(own ? [own.consent.signal] : []),
        ]),
        end: () => this.ledger.endTurn(turn.id),
      };
    } catch (error) {
      await this.ledger.endTurn(turn.id);
      throw error;
    }
  }

  private gate(
    turn: AdmittedTurn,
    route: ModelRoute,
    own: { connection: Connection; consent: Consent } | null,
  ): CallGate {
    const payer = own?.connection.id ?? 'owner';
    return {
      reserve: async ({ reserveNano }) => {
        if (own) this.vault.use(own.connection, own.consent);
        await this.outbox.flush(payer);
        if (!isPriceCurrent(route, this.now())) throw refuse('AI_MODE_DISABLED');
        return this.ledger.reserve(turn, {
          reserveNano,
          provider: route.provider,
          model: route.model,
        });
      },
      release: (ticket) => this.outbox.write(payer, ticket, () => this.ledger.release(ticket)),
      settle: async (ticket, result) => {
        // In memory first: it has to hold even if the ledger cannot be written.
        if (own) this.connections.react(own.connection, result);
        await this.outbox.write(payer, ticket, () => this.ledger.settle(ticket, result));
      },
    };
  }
}

/** Identifies what was submitted, so that a repeated id with other input is noticed. */
function digest({ conversationId, domain, locale, text }: ChatRequest): string {
  return createHash('sha256')
    .update(JSON.stringify([conversationId, domain ?? null, locale, text]))
    .digest('hex');
}
