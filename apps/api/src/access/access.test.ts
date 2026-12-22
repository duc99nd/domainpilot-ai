import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { clientAddress, clientId, csrfToken, isCsrfToken } from './client.js';
import { invitationDigest, newInvitationCode } from './ledger.js';
import { OAuthTransactions } from './oauth.js';
import { CredentialVault } from './vault.js';

const MINUTE = 60_000;

describe('client address', () => {
  it('counts trusted proxies from the right, where a visitor cannot write', () => {
    const header = '1.1.1.1, 2.2.2.2, 3.3.3.3';
    expect(clientAddress(header, 1)).toBe('3.3.3.3');
    expect(clientAddress(header, 2)).toBe('2.2.2.2');
    expect(clientAddress('::ffff:3.3.3.3', 1)).toBe('3.3.3.3');
  });

  it('is unknown rather than guessed', () => {
    expect(clientAddress('1.1.1.1', 0)).toBeNull();
    expect(clientAddress('1.1.1.1', 2)).toBeNull();
    expect(clientAddress(undefined, 1)).toBeNull();
    expect(clientAddress('1.1.1.1, not-an-address', 1)).toBeNull();
  });

  it('treats a /64 network of IPv6 as one client', () => {
    const net = clientAddress('2001:db8:1:2:aaaa::1', 1);
    expect(clientAddress('2001:0db8:0001:0002:bbbb:0:0:9', 1)).toBe(net);
    expect(clientAddress('2001:db8:1:3::1', 1)).not.toBe(net);
    expect(clientAddress('2001:db8::1', 1)).toBe('2001:db8:0:0');
  });

  it('becomes a pseudonym that changes every day', () => {
    const at = (day: string, forwarded: string) =>
      clientId(
        { headers: { 'x-forwarded-for': forwarded } } as never,
        1,
        'secret',
        new Date(`${day}T12:00:00Z`),
      ).ipId;
    expect(at('2026-12-22', '3.3.3.3')).toBe(at('2026-12-22', '3.3.3.3'));
    expect(at('2026-12-22', '3.3.3.3')).not.toBe(at('2026-12-23', '3.3.3.3'));
    expect(at('2026-12-22', '3.3.3.3')).not.toContain('3.3.3.3');
    expect(at('2026-12-22', 'nonsense')).toBe('shared');
  });
});

describe('tokens and codes', () => {
  it('ties the CSRF token to the session', () => {
    const token = csrfToken('user-a', 'secret');
    expect(isCsrfToken(token, 'user-a', 'secret')).toBe(true);
    expect(isCsrfToken(token, 'user-b', 'secret')).toBe(false);
    expect(isCsrfToken(undefined, 'user-a', 'secret')).toBe(false);
  });

  it('creates long invitation codes that survive being typed', () => {
    const codes = new Set(Array.from({ length: 200 }, newInvitationCode));
    expect(codes.size).toBe(200);
    for (const code of codes)
      expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(invitationDigest('o1l00-aaaaa')).toBe(invitationDigest('01100AAAAA'));
  });
});

describe('credential vault', () => {
  const open = (vault: CredentialVault, userId = 'a') =>
    vault.open({
      userId,
      provider: 'openrouter',
      method: 'oauth',
      credential: 'sk-fake-hidden',
      credentialLimitUsd: null,
    });

  it('forgets after 15 idle minutes, and after 30 minutes in any case', () => {
    let now = 0;
    const vault = new CredentialVault(undefined, () => now);
    const idle = open(vault);
    now = 15 * MINUTE - 1;
    expect(vault.find('a')).toBe(idle);
    now += 1;
    expect(vault.find('a')).toBeNull();
    expect(idle.signal.aborted).toBe(true);
    expect(() => idle.credential()).toThrow('BYOK_NOT_CONNECTED');

    const busy = open(vault);
    for (let minute = 10; minute < 30; minute += 10) {
      now += 10 * MINUTE;
      vault.touch(busy);
      expect(vault.find('a')).toBe(busy);
    }
    now += 10 * MINUTE;
    expect(vault.find('a')).toBeNull();
    vault.closeAll();
  });

  it('keeps one connection per session, within a limit for the process', () => {
    const vault = new CredentialVault({ idleMs: MINUTE, absoluteMs: MINUTE, maxConnections: 2 });
    const first = open(vault);
    const second = open(vault);
    expect(first.signal.aborted).toBe(true);
    expect(vault.find('a', first.id)).toBeNull();
    expect(vault.find('b', second.id)).toBeNull();
    open(vault, 'b');
    expect(() => open(vault, 'c')).toThrow('AI_BUSY');
    vault.closeAll();
  });

  it('does not show the credential when an object is printed', () => {
    const vault = new CredentialVault();
    const connection = open(vault);
    expect(
      JSON.stringify(connection) + inspect(connection, { depth: 5, showHidden: true }),
    ).not.toContain('sk-fake-hidden');
    vault.closeAll();
  });
});

describe('OAuth transactions', () => {
  it('expire, work once and belong to one session', () => {
    let now = 0;
    const transactions = new OAuthTransactions(10 * MINUTE, () => now);
    const begin = (userId: string) =>
      transactions.begin({ userId, provider: 'openrouter', returnTo: 'settings' })!;
    const a = begin('a');
    expect(transactions.consume(a.state, 'b')).toBeNull();
    expect(transactions.consume(a.state, 'a')).toMatchObject({ verifier: a.verifier });
    expect(transactions.consume(a.state, 'a')).toBeNull();
    const old = begin('a');
    const current = begin('a');
    expect(transactions.consume(old.state, 'a')).toBeNull();
    now = 10 * MINUTE;
    expect(transactions.consume(current.state, 'a')).toBeNull();
  });
});

describe('configuration', () => {
  const BASE = { DATABASE_URL: 'postgresql://x/y', SESSION_SECRET: 'r'.repeat(40) };
  const PUBLIC = {
    ...BASE,
    DATABASE_URL: 'postgresql://user@db.example/demo?sslmode=verify-full',
    PUBLIC_MODE: 'true',
    WEB_ORIGIN: 'https://demo.example',
    ALLOW_FAILURE_SIMULATION: 'false',
  };
  const SPONSORED = {
    AI_SPONSORED_ENABLED: 'true',
    SPONSORED_PROVIDER: 'openrouter',
    SPONSORED_MODEL: 'openai/gpt-6-luna',
    SPONSORED_API_KEY: 'sk-fake-secret-value',
  };

  it('starts with every paid mode off and a budget of zero', () => {
    expect(loadConfig(BASE)).toMatchObject({
      AI_SPONSORED_ENABLED: false,
      AI_BYOK_ENABLED: false,
      AI_BYOK_MANUAL_KEYS: false,
      SPONSORED_MONTHLY_BUDGET_USD: 0,
      AI_SPONSORED_TURNS: 5,
      AI_SPONSORED_CALLS_PER_DAY: 50,
      TRUSTED_PROXY_HOPS: 0,
    });
  });

  it.each([
    ['a raised limit', { AI_SPONSORED_TURNS: '6' }],
    ['a raised daily limit', { AI_SPONSORED_CALLS_PER_DAY: '51' }],
    ['a test server outside of tests', { AI_TEST_UPSTREAM: 'http://127.0.0.1:1' }],
    ['a test server elsewhere', { NODE_ENV: 'test', AI_TEST_UPSTREAM: 'http://evil.example' }],
    ['a paid demo mode', { AI_BYOK_ENABLED: 'true', LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'x' }],
    [
      'a key form next to a script of Cloudflare',
      { AI_BYOK_ENABLED: 'true', AI_BYOK_MANUAL_KEYS: 'true', TURNSTILE_SITE_KEY: 'a' },
    ],
    ['a sponsored mode without a key', { ...SPONSORED, SPONSORED_API_KEY: '' }],
    ['a sponsored model outside the catalog', { ...SPONSORED, SPONSORED_MODEL: 'other' }],
    [
      'a gateway without prices',
      { ...SPONSORED, SPONSORED_PROVIDER: 'gateway', SPONSORED_BASE_URL: 'https://g.example/v1' },
    ],
    ['public mode over http', { ...PUBLIC, WEB_ORIGIN: 'http://demo.example' }],
    [
      'public mode with an unverified database',
      { ...PUBLIC, DATABASE_URL: 'postgresql://user@db.example/demo?sslmode=require' },
    ],
    ['public mode with a weak secret', { ...PUBLIC, SESSION_SECRET: 'r'.repeat(20) }],
    ['public mode with failure simulation', { ...PUBLIC, ALLOW_FAILURE_SIMULATION: 'true' }],
    ['public mode with remote embeddings', { ...PUBLIC, EMBEDDING_PROVIDER: 'openai' }],
    ['public mode with pasted keys', { ...PUBLIC, AI_BYOK_MANUAL_KEYS: 'true' }],
    ['public sponsoring without Turnstile', { ...PUBLIC, ...SPONSORED }],
  ])('refuses %s without repeating a value', (_, env) => {
    let message = '';
    try {
      loadConfig({ ...BASE, ...env });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^Invalid configuration/);
    expect(message).not.toMatch(/sk-fake|evil|rrrr/);
  });

  it('accepts a complete public configuration', () => {
    expect(
      loadConfig({
        ...PUBLIC,
        ...SPONSORED,
        AI_BYOK_ENABLED: 'true',
        TURNSTILE_SITE_KEY: 'a',
        TURNSTILE_SECRET_KEY: 'b',
      }).PUBLIC_MODE,
    ).toBe(true);
  });
});
