/**
 * Safety rules for OpenAI-compatible gateways. The operator chooses the host,
 * so the key and the conversation must reach that host and no other.
 */

/** Wire format of an OpenAI-compatible API. Gateways do not all support both. */
export const GATEWAY_PROTOCOLS = ['chat-completions', 'responses'] as const;
export type GatewayProtocol = (typeof GATEWAY_PROTOCOLS)[number];

export const REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Validate a gateway base URL. Error messages never repeat the value: it may contain a key. */
export function parseGatewayUrl(value: string | undefined): URL {
  if (!value) throw new Error('LLM_PROVIDER=openai-compatible requires LLM_BASE_URL');
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !url.hostname) throw new Error('LLM_BASE_URL is not a valid URL');
  if (url.username || url.password)
    throw new Error('LLM_BASE_URL must not contain credentials; use LLM_API_KEY');
  if (url.search || url.hash) throw new Error('LLM_BASE_URL must not have a query or fragment');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname)))
    throw new Error('LLM_BASE_URL must use https (http is accepted for this machine only)');
  return url;
}

/**
 * `fetch` that refuses any other origin and never follows a redirect, which
 * would send the conversation, and possibly the key, somewhere else.
 */
export function gatewayFetch(base: URL): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== base.origin)
      throw new Error(`Blocked request to ${url.host}: only ${base.host} is configured`);
    return globalThis.fetch(input, { ...init, redirect: 'error' });
  };
}
