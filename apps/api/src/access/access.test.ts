import { inspect } from 'node:util';
import { catalogRoute } from '@careguide/ai';
import { describe, expect, it } from 'vitest';
import { describeError } from '../common/describe-error.js';
import { loadConfig } from '../config.js';
import { clientAddress, clientId, csrfToken, isCsrfToken } from './client.js';
import { invitationDigest, newInvitationCode } from './ledger.js';
import { OAuthTransactions } from './oauth.js';
import { LedgerOutbox } from './outbox.js';
import { ownerLimitProblem, readKeyLimit, visitorLimitProblem } from './provider-limits.js';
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

describe('spending limit at the provider', () => {
  const now = Date.parse('2026-12-23T00:00:00Z');
  const key = (data: object = {}) =>
    readKeyLimit({ data: { limit: 1, limit_remaining: 0.29, limit_reset: null, ...data } });
  const owner = (limit: ReturnType<typeof key>, nano = 1) =>
    ownerLimitProblem(limit, { budgetNano: 1_000_000_000, nano, now });
  const visitor = (limit: ReturnType<typeof key>, nano = 1) =>
    visitorLimitProblem(limit, { nano, now });

  it('is read in whole nano-dollars', () => {
    expect(key({ expires_at: '2026-12-23T01:00:00Z' })).toEqual({
      limitNano: 1_000_000_000,
      remainingNano: 290_000_000,
      reset: null,
      expiresAt: now + 60 * MINUTE,
    });
  });

  it.each([
    ['no limit', { limit: null, limit_remaining: null }],
    ['no remaining amount', { limit_remaining: undefined }],
    ['an unknown period', { limit_reset: 'hourly' }],
    ['no period', { limit_reset: undefined }],
    ['a negative amount', { limit_remaining: -1 }],
    ['text instead of a number', { limit: '1' }],
    ['a management key', { is_management_key: true }],
    ['an unreadable expiry', { expires_at: 'soon' }],
  ])('refuses %s for both payers', (_, data) => {
    expect(key(data)).toBeNull();
    expect(owner(key(data))).toBe('AI_MODE_DISABLED');
    expect(visitor(key(data))).toBe('BYOK_PROVIDER_LIMIT');
  });

  it('must not let the key of the owner spend more than the monthly budget', () => {
    expect(owner(key())).toBeNull();
    expect(owner(key({ limit_reset: 'monthly' }))).toBeNull();
    expect(owner(key({ limit: 1.01 }))).toBe('AI_MODE_DISABLED');
    // One dollar per day is up to 31 dollars per month.
    expect(owner(key({ limit_reset: 'daily' }))).toBe('AI_MODE_DISABLED');
    expect(owner(key({ limit_reset: 'weekly' }))).toBe('AI_MODE_DISABLED');
    expect(owner(key({ expires_at: '2026-12-22T00:00:00Z' }))).toBe('AI_MODE_DISABLED');
    expect(owner(key(), 290_000_000)).toBeNull();
    expect(owner(key(), 290_000_001)).toBe('SPONSOR_LIMIT');
  });

  it('must cover what a visitor allows', () => {
    expect(visitor(key({ limit_reset: 'daily' }), 290_000_000)).toBeNull();
    expect(visitor(key(), 290_000_001)).toBe('BYOK_PROVIDER_LIMIT');
    expect(visitor(key({ expires_at: '2026-12-22T00:00:00Z' }))).toBe('BYOK_PROVIDER_LIMIT');
  });
});

describe('results that cannot be written', () => {
  it('stop their payer only, and are written before its next request', async () => {
    const outbox = new LedgerOutbox();
    let available = false;
    const written: string[] = [];
    const write = (ticket: string) => async () => {
      if (!available) throw new Error('connection lost');
      written.push(ticket);
    };
    await outbox.write('owner', 't1', write('t1'));
    await expect(outbox.flush('owner')).rejects.toThrow('AI_STORE_UNAVAILABLE');
    await expect(outbox.flush('connection-a')).resolves.toBeUndefined();
    available = true;
    await outbox.flush('owner');
    await outbox.flush('owner');
    expect(written).toEqual(['t1']);
  });
});

describe('log lines about errors', () => {
  it('name type, code and place, but not the message', () => {
    const error = Object.assign(new TypeError('invalid value "Alex Marker"'), { code: 'P2002' });
    expect(describeError(error)).toMatch(/^TypeError P2002 at access\.test\.ts:\d+:\d+$/);
    expect(describeError(Object.assign(new Error('x'), { code: 'sk-fake secret' }))).not.toContain(
      'sk-fake',
    );
    expect(describeError('Alex Marker')).toBe('Unknown error');
    // A message can look like a line of the stack.
    const imitation = describeError(new Error('bad value\n    at home of Alex Marker (a.ts:1:2)'));
    expect(imitation).toMatch(/^Error at access\.test\.ts:\d+:\d+$/);
  });
});

describe('credential vault', () => {
  const ROUTE = catalogRoute('openrouter', 'openai/gpt-6-luna')!;
  const open = (vault: CredentialVault, userId = 'a') =>
    vault.open({
      userId,
      provider: 'openrouter',
      method: 'oauth',
      credential: 'sk-fake-hidden',
      limit: null,
    });

  it('forgets after 15 idle minutes, and after 30 minutes in any case', () => {
    let now = 0;
    const vault = new CredentialVault(undefined, () => now);
    const idle = open(vault);
    idle.allow(ROUTE, 1);
    const { signal } = idle.consent!;
    now = 15 * MINUTE - 1;
    expect(vault.find('a')).toBe(idle);
    now += 1;
    expect(vault.find('a')).toBeNull();
    expect(signal.aborted).toBe(true);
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
    first.allow(ROUTE, 1);
    const { signal } = first.consent!;
    const second = open(vault);
    expect(signal.aborted).toBe(true);
    expect(vault.find('a', first.id)).toBeNull();
    expect(vault.find('b', second.id)).toBeNull();
    open(vault, 'b');
    expect(() => open(vault, 'c')).toThrow('AI_BUSY');
    vault.closeAll();
  });

  it('lends the credential to the current consent only', () => {
    let now = 0;
    const vault = new CredentialVault(undefined, () => now);
    const connection = open(vault);
    expect(connection.version).toBe(1);
    connection.allow(ROUTE, 500);
    const first = connection.consent!;
    expect(vault.use(connection, first)).toBe('sk-fake-hidden');
    // The same model with a lower amount: what was running may not go on with the old one.
    connection.allow(ROUTE, 100);
    const second = connection.consent!;
    expect([first.signal.aborted, second.signal.aborted]).toEqual([true, false]);
    expect([first.maxCostNano, second.maxCostNano, second.version]).toEqual([500, 100, 2]);
    expect(() => vault.use(connection, first)).toThrow('AI_CONVERSATION_MODE');
    expect(vault.use(connection, second)).toBe('sk-fake-hidden');

    // Waiting for a decision of the visitor: refused, but the reply can still be finished.
    connection.suspend('BYOK_COST_UNKNOWN');
    expect(() => vault.use(connection, second)).toThrow('BYOK_COST_UNKNOWN');
    expect([second.signal.aborted, connection.version]).toEqual([false, 3]);
    connection.allow(ROUTE, 100);
    // Expired between two requests of a turn, before the timer has removed it.
    now = 15 * MINUTE;
    expect(() => vault.use(connection, connection.consent!)).toThrow('BYOK_NOT_CONNECTED');
    vault.closeAll();
  });

  it('drops a refused credential and keeps the reason', () => {
    const vault = new CredentialVault();
    const connection = open(vault);
    connection.allow(ROUTE, 1);
    const consent = connection.consent!;
    connection.block('BYOK_CREDENTIAL_REJECTED');
    expect(() => connection.credential()).toThrow('BYOK_CREDENTIAL_REJECTED');
    expect(() => vault.use(connection, consent)).toThrow('BYOK_CREDENTIAL_REJECTED');
    expect(vault.find('a')).toBe(connection);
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
  it('end when the visitor disconnects, without touching those of others', () => {
    const transactions = new OAuthTransactions();
    const begin = (userId: string) =>
      transactions.begin({ userId, provider: 'openrouter', returnTo: 'settings' })!;
    const [mine, theirs] = [begin('me'), begin('them')];
    transactions.cancel('me');
    expect(transactions.consume(mine.state, 'me')).toBeNull();
    expect(transactions.consume(theirs.state, 'them')).not.toBeNull();
  });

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
    ['a raised amount for visitors', { AI_BYOK_MAX_COST_USD: '2' }],
    [
      'embeddings on the bill of the owner next to a paid mode',
      { AI_BYOK_ENABLED: 'true', EMBEDDING_PROVIDER: 'openai', OPENAI_API_KEY: 'x' },
    ],
    ['longer messages', { AI_BYOK_ENABLED: 'true', CHAT_MAX_INPUT_CHARS: '1001' }],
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
    [
      'public mode with providers that state no limit',
      { ...PUBLIC, AI_BYOK_WITHOUT_PROVIDER_LIMIT: 'true' },
    ],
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
