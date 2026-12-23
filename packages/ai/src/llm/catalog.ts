/**
 * Providers a visitor or the owner may pay for. Endpoints, models, prices and routing rules
 * are fixed here: a request can name an entry, but never supply a URL, a price or a model id
 * of its own. A provider that is not listed cannot be used.
 */

export interface ModelPrice {
  /**
   * The highest standard rate that can apply to an input token. Writing to a prompt cache can
   * cost more than reading the prompt, so the cache-write rate is used where there is one.
   */
  inputUsdPerMTok: number;
  outputUsdPerMTok: number;
}

export interface CatalogModel {
  id: string;
  label: string;
  price: ModelPrice;
  /** Fixed fields added to every request, such as routing limits. They replace SDK values. */
  body: Readonly<Record<string, unknown>>;
}

export interface CatalogProvider {
  id: 'openrouter' | 'openai';
  label: string;
  chatUrl: string;
  /** Reads the state of a key. Documented by the provider as free of charge. */
  keyCheckUrl: string;
  /** The key check also states the spending limit of the key and what is left of it. */
  reportsLimit: boolean;
  /** OAuth with PKCE, for providers that document it for third-party applications. */
  oauth: { authorizeUrl: string; exchangeUrl: string } | null;
  /** Page where the owner of a key revokes it. */
  revokeUrl: string;
  /** Name of the field that limits the output of a chat completion. */
  outputLimitField: 'max_tokens' | 'max_completion_tokens';
  /** The reply states what the call cost, in US dollars. */
  reportsCost: boolean;
  models: readonly CatalogModel[];
  priceSource: string;
  priceReviewedOn: string;
}

/** Keep OpenRouter on one upstream, at the listed price, without substitutions. */
function pinned(upstream: string, price: ModelPrice): CatalogModel['body'] {
  return {
    provider: {
      only: [upstream],
      allow_fallbacks: false,
      require_parameters: true,
      max_price: { prompt: price.inputUsdPerMTok, completion: price.outputUsdPerMTok },
    },
    // Reasoning counts against the output limit and could leave nothing for the reply.
    reasoning: { effort: 'none' },
  };
}

const SMALL: ModelPrice = { inputUsdPerMTok: 0.125, outputUsdPerMTok: 0.5 };
/** The list of OpenAI also has a price for prompts that stay in the cache for 12 hours. */
const SMALL_DIRECT: ModelPrice = { inputUsdPerMTok: 0.25, outputUsdPerMTok: 0.5 };

export const PROVIDER_CATALOG: readonly CatalogProvider[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    chatUrl: 'https://openrouter.ai/api/v1/chat/completions',
    keyCheckUrl: 'https://openrouter.ai/api/v1/key',
    reportsLimit: true,
    oauth: {
      authorizeUrl: 'https://openrouter.ai/auth',
      exchangeUrl: 'https://openrouter.ai/api/v1/auth/keys',
    },
    revokeUrl: 'https://openrouter.ai/settings/keys',
    outputLimitField: 'max_tokens',
    reportsCost: true,
    models: [
      {
        id: 'openai/gpt-6-luna',
        label: 'GPT-6 Luna',
        price: SMALL,
        body: pinned('openai', SMALL),
      },
      {
        id: 'anthropic/claude-haiku-5.5',
        label: 'Claude Haiku 5.5',
        price: SMALL,
        body: pinned('anthropic', SMALL),
      },
    ],
    priceSource: 'https://openrouter.ai/api/v1/models',
    priceReviewedOn: '2026-12-23',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    chatUrl: 'https://api.openai.com/v1/chat/completions',
    keyCheckUrl: 'https://api.openai.com/v1/models',
    // No documented way for a key to read its own limit. Offered only if the owner allows it.
    reportsLimit: false,
    // OpenAI documents no way for a visitor to lend a key to somebody else's website.
    oauth: null,
    revokeUrl: 'https://platform.openai.com/api-keys',
    outputLimitField: 'max_completion_tokens',
    reportsCost: false,
    models: [
      {
        id: 'gpt-6-luna',
        label: 'GPT-6 Luna',
        price: SMALL_DIRECT,
        // Chat Completions accepts tools for this model only without reasoning.
        body: { reasoning_effort: 'none', store: false },
      },
    ],
    priceSource: 'https://developers.openai.com/api/docs/pricing',
    priceReviewedOn: '2026-12-23',
  },
];

/** One fixed way to reach one model. Built on the server, shared by every call of a turn. */
export interface ModelRoute {
  readonly provider: string;
  readonly model: string;
  readonly label: string;
  readonly chatUrl: string;
  readonly outputLimitField: 'max_tokens' | 'max_completion_tokens';
  readonly reportsCost: boolean;
  readonly body: Readonly<Record<string, unknown>>;
  /** Whole nano-dollars (1e-9 USD) per token, rounded up. */
  readonly inputNanoPerToken: number;
  readonly outputNanoPerToken: number;
  readonly priceReviewedOn: string;
}

/** 1 USD per million tokens is 1,000 nano-dollars per token. */
export const nanoPerToken = (usdPerMTok: number) => Math.ceil(usdPerMTok * 1000 - 1e-6);
export const usdFromNano = (nano: number) => nano / 1e9;
/** Rounded up: for a cost. The small offset hides the error of the binary fraction. */
export const nanoFromUsd = (usd: number) => Math.ceil(usd * 1e9 - 1e-3);
/** Rounded down: for a limit. */
export const nanoWithinUsd = (usd: number) => Math.floor(usd * 1e9 + 1e-3);

export const catalogProvider = (id: string): CatalogProvider | undefined =>
  PROVIDER_CATALOG.find((p) => p.id === id);

export function catalogRoute(providerId: string, modelId: string): ModelRoute | null {
  const provider = PROVIDER_CATALOG.find((p) => p.id === providerId);
  const model = provider?.models.find((m) => m.id === modelId);
  if (!provider || !model) return null;
  return Object.freeze({
    provider: provider.id,
    model: model.id,
    label: model.label,
    chatUrl: provider.chatUrl,
    outputLimitField: provider.outputLimitField,
    reportsCost: provider.reportsCost,
    body: model.body,
    inputNanoPerToken: nanoPerToken(model.price.inputUsdPerMTok),
    outputNanoPerToken: nanoPerToken(model.price.outputUsdPerMTok),
    priceReviewedOn: provider.priceReviewedOn,
  });
}

/** A price that nobody has checked for this long is not a reliable bound. */
export const PRICE_MAX_AGE_DAYS = 90;

export function isPriceCurrent(route: Pick<ModelRoute, 'priceReviewedOn'>, now: Date): boolean {
  const reviewed = Date.parse(`${route.priceReviewedOn}T00:00:00Z`);
  const age = now.getTime() - reviewed;
  return (
    Number.isFinite(reviewed) && age > -2 * 86_400_000 && age <= PRICE_MAX_AGE_DAYS * 86_400_000
  );
}
