import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { catalogRoute } from '@careguide/ai';
import { createPrismaClient, type Database } from '@careguide/database';
import type { ChatRequest } from '@careguide/shared';
import { AiAccess, accessLimits, type StartedTurn } from '../src/access/access.service.js';
import type { Visitor } from '../src/access/client.js';
import { AiLedger } from '../src/access/ledger.js';
import { Upstream } from '../src/access/upstream.js';
import { CredentialVault } from '../src/access/vault.js';
import { loadConfig } from '../src/config.js';
import { startFakeUpstream, type FakeUpstream } from './fake-upstream.js';
import { forgetLimits } from './harness.js';

/**
 * Money and credentials within one turn. The parts are the real ones, with a clock that the
 * tests move, so moments between two requests of a turn can be reached exactly.
 */
const LUNA = 'openai/gpt-6-luna';
const HAIKU = 'anthropic/claude-haiku-5.5';
const KEY = 'sk-fake-visitor-key';
const OWNER_KEY = 'sk-fake-owner-key';
const MINUTE = 60_000;
/** The day of the last price review, so that these tests do not depend on the next one. */
const NOON = `${catalogRoute('openrouter', LUNA)!.priceReviewedOn}T12:00:00Z`;

let db: Database;
let fake: FakeUpstream;
let now: Date;
let access: AiAccess;
let vault: CredentialVault;
const later = (ms: number) => (now = new Date(now.getTime() + ms));

function build(env: Record<string, string> = {}): AiAccess {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: process.env['TEST_DATABASE_URL'],
    SESSION_SECRET: 'integration-tests-only-secret',
    AI_TEST_UPSTREAM: fake.url,
    AI_BYOK_ENABLED: 'true',
    AI_BYOK_MANUAL_KEYS: 'true',
    AI_SPONSORED_ENABLED: 'true',
    SPONSORED_PROVIDER: 'openrouter',
    SPONSORED_MODEL: LUNA,
    SPONSORED_API_KEY: OWNER_KEY,
    SPONSORED_MONTHLY_BUDGET_USD: '1',
    ...env,
  });
  vault?.closeAll();
  vault = new CredentialVault(undefined, () => now.getTime());
  return new AiAccess(
    config,
    new AiLedger(db, accessLimits(config), () => now),
    vault,
    new Upstream(config.AI_TEST_UPSTREAM),
    () => now,
  );
}

beforeAll(async () => {
  db = createPrismaClient(process.env['TEST_DATABASE_URL']);
  fake = await startFakeUpstream();
});
afterAll(async () => {
  vault?.closeAll();
  await fake?.close();
  await db.$disconnect();
});
beforeEach(async () => {
  fake.reset();
  now = new Date(NOON);
  access = build();
  await db.$executeRaw`TRUNCATE ai_dispatches, ai_turns, ai_invitations, ai_switches`;
  await forgetLimits(db);
});

const visitor = (): Visitor => ({
  userId: randomUUID(),
  client: { ipId: randomUUID() } as Visitor['client'],
});
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: { code?: string; message: string }) => error.code ?? error.message,
  );
const connectionOf = async (who: Visitor) => (await access.status(who)).byok.connection;
const rows = () => db.aiDispatch.findMany({ orderBy: { createdAt: 'asc' } });

async function accept(who: Visitor, maxCostUsd = 0.5, model = LUNA) {
  const { id } = (await connectionOf(who))!;
  await access.connections.consent(who, { connectionId: id, model, maxCostUsd });
}
async function connected(maxCostUsd = 0.5) {
  const who = visitor();
  await access.connections.connectManual(who, { provider: 'openrouter', key: KEY });
  await accept(who, maxCostUsd);
  return who;
}
async function invited() {
  const who = visitor();
  const { code: invitation } = await access.ledger.issue({ validForMs: 60 * MINUTE });
  await access.redeem(who, invitation);
  return who;
}

async function begin(
  who: Visitor,
  mode: 'byok' | 'sponsored',
  meanwhile: () => unknown = () => undefined,
): Promise<StartedTurn> {
  const connection = await connectionOf(who);
  const request = {
    conversationId: randomUUID(),
    locale: 'en',
    text: 'Is there parking?',
    ai:
      mode === 'sponsored'
        ? { mode, turnId: randomUUID() }
        : {
            mode,
            turnId: randomUUID(),
            connectionId: connection?.id ?? 'none',
            version: connection?.version ?? 1,
          },
  } as ChatRequest;
  return (await access.begin(who, request, async () => meanwhile()))!;
}
/** One request of a turn, the way the planner makes it. */
const send = ({ execution, signal }: StartedTurn) =>
  code(
    execution.provider.plan({
      system: 'Plan.',
      history: [],
      user: 'Is there parking?',
      tools: [],
      ...(signal ? { signal } : {}),
    }),
  );
/** Why the transport stopped the last request; the SDK reports only a connection error. */
const refusal = (turn: StartedTurn) => turn.execution.refused()?.code ?? null;

describe('consent of a visitor', () => {
  it('is checked again before every request, so a change reaches a running turn', async () => {
    const who = await connected();
    const turn = await begin(who, 'byok');
    expect(await send(turn)).toBe('ok');
    await accept(who, 0.1, HAIKU);
    expect(turn.signal!.aborted).toBe(true);
    expect(await send(turn)).not.toBe('ok');
    // Not even without the signal: the credential is not lent to an old consent.
    expect(await send({ ...turn, signal: undefined })).not.toBe('ok');
    await turn.end();
    expect(fake.chats).toHaveLength(1);

    const next = await begin(who, 'byok');
    expect(await send(next)).toBe('ok');
    expect(fake.chats.map((c) => c.body['model'])).toEqual([LUNA, HAIKU]);
    await next.end();
  });

  it.each([
    ['a lower amount', (who: Visitor) => accept(who, 0), 'AI_CONVERSATION_MODE'],
    ['a disconnect', (who: Visitor) => access.connections.disconnect(who), 'BYOK_NOT_CONNECTED'],
    ['the expiry of the connection', () => later(15 * MINUTE), 'BYOK_NOT_CONNECTED'],
  ])('is one unit: %s while a turn starts refuses that turn', async (_, change, expected) => {
    const who = await connected();
    expect(await code(begin(who, 'byok', () => change(who)))).toBe(expected);
    expect(fake.chats).toHaveLength(0);
    // The place of the refused turn is free again.
    const other = await connected();
    await (await begin(other, 'byok')).end();
  });

  it('ends with the connection, also between two requests of a turn', async () => {
    const who = await connected();
    const turn = await begin(who, 'byok');
    expect(await send(turn)).toBe('ok');
    later(15 * MINUTE);
    expect(await send(turn)).not.toBe('ok');
    expect(fake.chats).toHaveLength(1);
    await turn.end();
    expect(await connectionOf(who)).toBeNull();
    expect(await code(begin(who, 'byok'))).toBe('BYOK_NOT_CONNECTED');
  });
});

describe('decisions that overlap', () => {
  /** The next key check waits until it is released; later ones do not. */
  function holdKeyCheck() {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const hold = { waiting: false, release };
    fake.onKeyCheck = () => {
      if (hold.waiting) return;
      hold.waiting = true;
      return held;
    };
    return hold;
  }

  it('leave the later of two consents, whichever check ends first', async () => {
    const who = await connected(0.3);
    const hold = holdKeyCheck();
    const first = code(accept(who, 0.5));
    await expect.poll(() => hold.waiting).toBe(true);
    expect(await code(accept(who, 0.1))).toBe('ok');
    hold.release();
    expect(await first).toBe('BYOK_CONSENT_REQUIRED');
    expect(await connectionOf(who)).toMatchObject({ state: 'active', maxCostUsd: 0.1 });
  });

  it('do not accept a consent that was given before an unknown cost was seen', async () => {
    const who = await connected();
    const turn = await begin(who, 'byok');
    const hold = holdKeyCheck();
    const waiting = code(accept(who, 0.4));
    await expect.poll(() => hold.waiting).toBe(true);
    fake.onChat = () => ({ status: 500 });
    await send(turn);
    await turn.end();
    hold.release();
    expect(await waiting).toBe('BYOK_COST_UNKNOWN');
    expect(await code(begin(who, 'byok'))).toBe('BYOK_COST_UNKNOWN');
  });

  it('store no credential after a disconnect or a newer connection', async () => {
    const who = visitor();
    const connect = (key: string) =>
      code(access.connections.connectManual(who, { provider: 'openrouter', key }));
    const left = holdKeyCheck();
    const first = connect(KEY);
    await expect.poll(() => left.waiting).toBe(true);
    access.connections.disconnect(who);
    left.release();
    expect(await first).toBe('BYOK_NOT_CONNECTED');
    expect(await connectionOf(who)).toBeNull();

    const older = holdKeyCheck();
    const second = connect(KEY);
    await expect.poll(() => older.waiting).toBe(true);
    expect(await connect('sk-fake-newer-key')).toBe('ok');
    older.release();
    expect(await second).toBe('BYOK_NOT_CONNECTED');
    expect(vault.find(who.userId)!.credential()).toBe('sk-fake-newer-key');
  });
});

describe('failures of a visitor’s connection', () => {
  it('keep the connection when a key check fails for another reason than the key', async () => {
    const who = await connected();
    fake.onKeyCheck = () => ({ status: 403 });
    expect(await code(accept(who, 0.2))).toBe('PROVIDER_UNREACHABLE');
    expect(await connectionOf(who)).toMatchObject({ state: 'active', maxCostUsd: 0.5 });
  });

  it('drop the credential as soon as the provider refuses it', async () => {
    const who = await connected();
    const connection = vault.find(who.userId)!;
    fake.onChat = () => ({ status: 401 });
    const turn = await begin(who, 'byok');
    expect(await send(turn)).not.toBe('ok');
    expect(() => connection.credential()).toThrow('BYOK_CREDENTIAL_REJECTED');
    fake.onChat = () => undefined;
    // Within the same turn too.
    expect(await send(turn)).not.toBe('ok');
    await turn.end();
    expect(fake.chats).toHaveLength(1);
    expect(await connectionOf(who)).toMatchObject({
      state: 'blocked',
      blockedReason: 'BYOK_CREDENTIAL_REJECTED',
    });
    const { id } = connection;
    const again = { connectionId: id, model: LUNA, maxCostUsd: 0.1 };
    expect(await code(access.connections.consent(who, again))).toBe('BYOK_CREDENTIAL_REJECTED');
    expect((await access.status(who)).sponsored.reason).toBeNull();
  });

  it.each([
    ['a cost above the reservation', { usage: { cost: 0.4 } }, 'cost_above_bound'],
    ['more tokens than allowed', { usage: { prompt_tokens: 4097 } }, 'tokens_above_limit'],
    ['another model', { model: 'openai/gpt-6-astra' }, 'model_mismatch'],
  ])('stop the connection for good after %s', async (_, reply, reason) => {
    const who = await connected();
    fake.onChat = () => reply;
    const turn = await begin(who, 'byok');
    await send(turn);
    await send(turn);
    await turn.end();
    expect(fake.chats).toHaveLength(1);
    expect(await rows()).toMatchObject([{ payer: 'visitor', reason }]);
    expect(await connectionOf(who)).toMatchObject({ blockedReason: 'BYOK_COST_UNEXPECTED' });
    expect(await code(begin(who, 'byok'))).toBe('BYOK_COST_UNEXPECTED');
    // Nobody else is concerned.
    expect(await db.aiSwitch.count()).toBe(0);
    fake.onChat = () => undefined;
    const other = await begin(await connected(), 'byok');
    expect(await send(other)).toBe('ok');
    await other.end();
  });

  it.each([
    ['500', { status: 500 }],
    ['a reply without usage', { usage: null }],
  ])('ask for the consent again after %s, with the open amount in view', async (_, reply) => {
    const who = await connected();
    fake.onChat = () => reply;
    const turn = await begin(who, 'byok');
    await send(turn);
    await send(turn);
    await turn.end();
    expect(fake.chats).toHaveLength(1);
    expect(await code(begin(who, 'byok'))).toBe('BYOK_COST_UNKNOWN');
    const connection = (await connectionOf(who))!;
    expect(connection).toMatchObject({
      state: 'connected',
      blockedReason: 'BYOK_COST_UNKNOWN',
      version: 2,
      usage: { calls: 1, unknownCalls: 1 },
    });
    expect(connection.usage.reservedUsd).toBeGreaterThan(0.0002);
    // The open amount still counts against what is accepted now.
    fake.onChat = () => undefined;
    await accept(who, 0.0002);
    expect(await code(begin(who, 'byok'))).toBe('BYOK_SPENDING_LIMIT');
    await accept(who, 0.1);
    const next = await begin(who, 'byok');
    expect(await send(next)).toBe('ok');
    await next.end();
  });

  it('keep a pause that the provider asked for, whatever is accepted meanwhile', async () => {
    const who = await connected();
    fake.onChat = () => ({ status: 429, headers: { 'retry-after': '40' } });
    const turn = await begin(who, 'byok');
    await send(turn);
    await turn.end();
    await accept(who, 0.2);
    expect(await code(begin(who, 'byok'))).toBe('AI_PAUSED');
    later(41_000);
    await (await begin(who, 'byok')).end();
  });
});

describe('limits at the provider', () => {
  it('must cover the amount that a visitor accepts, and are checked again', async () => {
    fake.keyInfo = { limit_remaining: 0.2 };
    const who = visitor();
    await access.connections.connectManual(who, { provider: 'openrouter', key: KEY });
    expect(await code(accept(who, 0.3))).toBe('BYOK_PROVIDER_LIMIT');
    expect(await code(accept(who, 0.2))).toBe('ok');
    fake.keyInfo = { limit_remaining: 0 };
    await (await begin(who, 'byok')).end();
    later(5 * MINUTE + 1);
    expect(await code(begin(who, 'byok'))).toBe('BYOK_PROVIDER_LIMIT');
    fake.keyInfo = {};
    fake.revoked.add(KEY);
    later(5 * MINUTE + 1);
    expect(await code(begin(who, 'byok'))).toBe('BYOK_CREDENTIAL_REJECTED');
    expect(await connectionOf(who)).toBeNull();
    expect(fake.chats).toHaveLength(0);
  });

  it.each([
    ['no limit', { limit: null, limit_remaining: null }, 'AI_MODE_DISABLED'],
    ['a limit above the budget', { limit: 5, limit_remaining: 1 }, 'AI_MODE_DISABLED'],
    ['a limit that returns every day', { limit_reset: 'daily' }, 'AI_MODE_DISABLED'],
    ['a management key', { is_management_key: true }, 'AI_MODE_DISABLED'],
    ['an expired key', { expires_at: NOON.replace('T12', 'T11') }, 'AI_MODE_DISABLED'],
    ['too little left for a turn', { limit_remaining: 0.001 }, 'SPONSOR_LIMIT'],
  ])('switch the sponsored mode off for %s', async (_, info, expected) => {
    const who = await invited();
    fake.keyInfo = info;
    later(MINUTE + 1);
    expect(await code(begin(who, 'sponsored'))).toBe(expected);
    expect((await access.status(who)).sponsored.reason).toBe(expected);
    expect(fake.chats).toHaveLength(0);
    // Only the owner can repair it; the next look finds that out.
    fake.keyInfo = {};
    later(MINUTE + 1);
    await (await begin(who, 'sponsored')).end();
  });

  it('that cannot be read switch the sponsored mode off', async () => {
    fake.revoked.add(OWNER_KEY);
    expect(await code(invited())).toBe('AI_MODE_DISABLED');
  });

  it('that could not be read once are not shown as a reason for longer than a minute', async () => {
    const who = await invited();
    later(MINUTE + 1);
    fake.onKeyCheck = () => ({ status: 500 });
    expect(await code(begin(who, 'sponsored'))).toBe('AI_MODE_DISABLED');
    expect((await access.status(who)).sponsored.reason).toBe('AI_MODE_DISABLED');
    // The interface sends nothing while it shows a reason, so the reason has to end by itself.
    later(MINUTE + 1);
    expect((await access.status(who)).sponsored.reason).toBeNull();
    // Showing it is not trusting it: the next turn still asks.
    expect(await code(begin(who, 'sponsored'))).toBe('AI_MODE_DISABLED');
  });
});

describe('a ledger that is away when a result arrives', () => {
  const away = () => db.$executeRaw`ALTER TABLE ai_dispatches RENAME TO ai_dispatches_away`;
  const back = () => db.$executeRaw`ALTER TABLE ai_dispatches_away RENAME TO ai_dispatches`;

  it('lets the answer through, sends nothing more, and recovers without a loss', async () => {
    const who = await invited();
    const turn = await begin(who, 'sponsored');
    fake.onChat = () => ({ delayMs: 300 });
    const reply = send(turn);
    await expect.poll(() => fake.chats.length).toBe(1);
    await away();
    try {
      expect(await reply).toBe('ok');
      expect(await send(turn)).not.toBe('ok');
      expect(await code(begin(who, 'sponsored'))).toBe('AI_STORE_UNAVAILABLE');
      expect(fake.chats).toHaveLength(1);
    } finally {
      await back();
    }
    expect(await rows()).toMatchObject([{ status: 'RESERVED', costNano: null }]);
    expect(await send(turn)).toBe('ok');
    await turn.end();
    expect(await rows()).toMatchObject([
      { status: 'SETTLED', costNano: 120_000n },
      { status: 'SETTLED', costNano: 120_000n },
    ]);
  });

  it('gets the result at the latest when the server stops', async () => {
    const who = await invited();
    const turn = await begin(who, 'sponsored');
    fake.onChat = () => ({ delayMs: 300 });
    const reply = send(turn);
    await expect.poll(() => fake.chats.length).toBe(1);
    await away();
    await reply.finally(back);
    expect(await rows()).toMatchObject([{ status: 'RESERVED' }]);
    await access.onModuleDestroy();
    expect(await rows()).toMatchObject([{ status: 'SETTLED', costNano: 120_000n }]);
  });

  it('hears of a refused key even if the owner has closed the request by hand', async () => {
    const who = await invited();
    const turn = await begin(who, 'sponsored');
    fake.onChat = () => ({ delayMs: 300, status: 401 });
    const reply = send(turn);
    await expect.poll(() => fake.chats.length).toBe(1);
    await away();
    await reply.finally(back);
    await turn.end();
    later(5 * MINUTE);
    expect(await access.ledger.reconcile('all', null)).toBe(1);
    expect(await code(begin(who, 'sponsored'))).toBe('AI_PAUSED');
    expect(await db.aiSwitch.findMany()).toMatchObject([{ scope: 'owner:auto', reason: 'auth' }]);
    expect(await rows()).toMatchObject([{ status: 'SETTLED', reason: 'reconciled:no_result' }]);
  });

  it('does not forget that the provider refused the key of the owner', async () => {
    const who = await invited();
    const turn = await begin(who, 'sponsored');
    fake.onChat = () => ({ delayMs: 300, status: 401 });
    const reply = send(turn);
    await expect.poll(() => fake.chats.length).toBe(1);
    await away();
    await reply.finally(back);
    expect(await db.aiSwitch.count()).toBe(0);
    fake.onChat = () => undefined;
    expect(await send(turn)).not.toBe('ok');
    expect(refusal(turn)).toBeNull();
    await turn.end();
    expect(fake.chats).toHaveLength(1);
    expect(await db.aiSwitch.findMany()).toMatchObject([{ scope: 'owner:auto', reason: 'auth' }]);
    expect(await code(begin(who, 'sponsored'))).toBe('AI_PAUSED');
  });
});
