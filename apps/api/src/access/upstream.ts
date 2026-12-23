import { createHash } from 'node:crypto';
import { CallRefusedError } from '@careguide/ai';
import type { AppConfig } from '../config.js';
import { readKeyLimit, type KeyLimit } from './provider-limits.js';

const TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 8000;

/** Requests to fixed addresses that cost nothing: OAuth exchange, key check and Turnstile. */
export class Upstream {
  /** Turnstile rejects a used token only after a few seconds, so this process remembers it. */
  private readonly usedTokens = new Map<string, number>();

  constructor(private readonly testOrigin?: string) {}

  /** In tests every address leads to the local stand-in, with the real host as first folder. */
  readonly resolve = (url: string): string => {
    if (!this.testOrigin) return url;
    const { host, pathname, search } = new URL(url);
    return `${this.testOrigin}/${host}${pathname}${search}`;
  };

  /** Trade the code of a finished sign-in for a key. Errors carry no detail. */
  async exchangeCode(url: string, code: string, verifier: string): Promise<string> {
    const reply = await this.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
    });
    const key = (reply.body as { key?: unknown } | null)?.key;
    if (!reply.ok || typeof key !== 'string' || !/^[\x21-\x7e]{8,300}$/.test(key))
      throw new CallRefusedError('BYOK_OAUTH_FAILED');
    return key;
  }

  /**
   * Ask the provider whether it accepts a key, and for the spending limit of the key if the
   * provider states one. Both endpoints are documented as free of charge.
   */
  async checkKey(url: string, credential: string): Promise<KeyLimit | null> {
    const reply = await this.request(url, { headers: { authorization: `Bearer ${credential}` } });
    // Only 401 is about the key. A 403 can come from a firewall or a region.
    if (reply.status === 401) throw new CallRefusedError('BYOK_CREDENTIAL_REJECTED');
    if (!reply.ok) throw new CallRefusedError('PROVIDER_UNREACHABLE');
    return readKeyLimit(reply.body);
  }

  async verifyTurnstile(input: {
    secret: string;
    token: string | undefined;
    hostname: string;
    action: string;
  }): Promise<void> {
    const refuse = () => new CallRefusedError('AI_VERIFICATION_FAILED');
    if (!input.token) throw refuse();
    const digest = createHash('sha256').update(input.token).digest('base64url');
    const now = Date.now();
    for (const [used, until] of this.usedTokens) if (until <= now) this.usedTokens.delete(used);
    if (this.usedTokens.has(digest) || this.usedTokens.size > 5000) throw refuse();
    this.usedTokens.set(digest, now + 5 * 60_000);
    const reply = await this.request(TURNSTILE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret: input.secret, response: input.token }),
    });
    const result = reply.body as { success?: unknown; hostname?: unknown; action?: unknown } | null;
    if (
      !reply.ok ||
      result?.success !== true ||
      result.hostname !== input.hostname ||
      result.action !== input.action
    )
      throw refuse();
  }

  private async request(url: string, init: RequestInit) {
    try {
      const response = await fetch(this.resolve(url), {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        // Not JSON: the caller treats it as an unusable reply.
      }
      return { ok: response.ok, status: response.status, body };
    } catch {
      throw new CallRefusedError('PROVIDER_UNREACHABLE');
    }
  }
}

/** Turnstile for one action of this site. Skipped where it is not configured. */
export async function verifyHuman(
  config: AppConfig,
  upstream: Upstream,
  action: string,
  token: string | undefined,
): Promise<void> {
  const secret = config.TURNSTILE_SECRET_KEY;
  // `loadConfig` demands the secret in public mode.
  if (!secret) return;
  await upstream.verifyTurnstile({
    secret,
    token,
    action,
    hostname: new URL(config.WEB_ORIGIN).hostname,
  });
}
