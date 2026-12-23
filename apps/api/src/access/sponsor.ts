import {
  DEFAULT_CALL_LIMITS,
  catalogProvider,
  catalogRoute,
  isPriceCurrent,
  nanoPerToken,
  nanoWithinUsd,
  parseGatewayUrl,
  type ModelRoute,
} from '@careguide/ai';
import type { AiErrorCode } from '@careguide/shared';
import type { AppConfig } from '../config.js';
import { maxCallNano, ownerLimitProblem, type KeyLimit } from './provider-limits.js';
import type { Upstream } from './upstream.js';

/** How long an answer of the provider about the key of the owner is relied on. */
const LIMIT_MAX_AGE_MS = 60_000;

/** The owner's route, built from the configuration once. */
export function sponsoredRoute(config: AppConfig): ModelRoute | null {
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

/** Decides whether the route of the owner may be used, apart from the limits in the ledger. */
export class SponsorPolicy {
  readonly route: ModelRoute | null;
  /** What the provider last said about the spending limit of the owner's key. */
  private limit: { value: KeyLimit | null; until: number } | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly upstream: Upstream,
    private readonly now: () => Date,
  ) {
    this.route = sponsoredRoute(config);
  }

  /** Why the route must not be used for this many turns. Null: it may be used. */
  async problem(turns: number): Promise<AiErrorCode | null> {
    if (!this.route) return 'AI_MODE_DISABLED';
    if (this.config.SPONSORED_PROVIDER === 'openrouter') await this.refreshLimit();
    return this.knownProblem(turns);
  }

  /** The same for the interface, from what is known: looking at a page contacts nobody. */
  knownProblem(turns = 1): AiErrorCode | null {
    const { route, config } = this;
    if (!route || !isPriceCurrent(route, this.now())) return 'AI_MODE_DISABLED';
    // A gateway cannot be asked: the owner confirms that it stops at an amount by itself.
    if (config.SPONSORED_PROVIDER === 'gateway')
      return config.SPONSORED_HARD_CAP_CONFIRMED ? null : 'AI_MODE_DISABLED';
    // An old answer says nothing: a visitor who sees "off" would never ask for a new one.
    if (!this.limit || this.limit.until <= this.now().getTime()) return null;
    return ownerLimitProblem(this.limit.value, {
      budgetNano: nanoWithinUsd(config.SPONSORED_MONTHLY_BUDGET_USD),
      nano: turns * DEFAULT_CALL_LIMITS.maxCallsPerTurn * maxCallNano(route),
      now: this.now().getTime(),
    });
  }

  private async refreshLimit(): Promise<void> {
    const now = this.now().getTime();
    if (this.limit && this.limit.until > now) return;
    const { keyCheckUrl } = catalogProvider('openrouter')!;
    const value = await this.upstream
      .checkKey(keyCheckUrl, this.config.SPONSORED_API_KEY!)
      .catch(() => null);
    this.limit = { value, until: now + LIMIT_MAX_AGE_MS };
  }
}
