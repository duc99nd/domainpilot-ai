import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrismaClient, type Database } from '@careguide/database';
import {
  AiLedger,
  type AccessLimits,
  type AdmittedTurn,
  type TurnRequest,
} from '../src/access/ledger.js';
import { run } from '../src/cli/ai-access.js';
import { RateLimiter } from '../src/access/rate-limiter.js';
import { forgetLimits } from './harness.js';

/** The limits of the public site. One sponsored request costs at most one cent here. */
const CENT = 10_000_000;
const LIMITS: AccessLimits = {
  turnsPerInvitation: 5,
  grantMs: 15 * 60_000,
  callsPerTurn: 3,
  ownerTurnsPerIpDay: 10,
  ownerCallsPerDay: 50,
  ownerCallsPerMonth: 500,
  ownerBudgetNano: 100 * 100 * CENT,
  ownerMaxCallNano: CENT,
  visitorCallsPerConnection: 20,
  visitorCallsPerSessionDay: 40,
  visitorCallsPerIpDay: 40,
  activeTurnsPerSession: 1,
  activeTurns: 2,
  leaseMs: 90_000,
};
const NOON = '2026-06-10T12:00:00Z';
const CALL = { reserveNano: CENT, provider: 'fake', model: 'fake' };
const METERED = { kind: 'metered' as const, inputTokens: 100, outputTokens: 10, costNano: 1000 };

let db: Database;
/** A second pool of connections, like a second API process. */
let db2: Database;
let now: Date;
let ledger: AiLedger;
const clock = () => now;
const withLimits = (changes: Partial<AccessLimits>, database = db) =>
  new AiLedger(database, { ...LIMITS, ...changes }, clock);
const later = (ms: number) => (now = new Date(now.getTime() + ms));

beforeAll(() => {
  db = createPrismaClient(process.env['TEST_DATABASE_URL']);
  db2 = createPrismaClient(process.env['TEST_DATABASE_URL']);
});
afterAll(() => Promise.all([db.$disconnect(), db2.$disconnect()]));
beforeEach(async () => {
  now = new Date(NOON);
  ledger = withLimits({});
  await db.$executeRaw`TRUNCATE ai_dispatches, ai_turns, ai_invitations, ai_switches`;
  await forgetLimits(db);
});

async function invited(l = ledger, ipId: string = randomUUID()) {
  const userId = randomUUID();
  const { code, id } = await l.issue({ validForMs: 86_400_000 });
  await l.redeem({ code, userId, ipId });
  return { id, userId, ipId };
}
const request = (who: { userId: string; ipId: string }, more: Partial<TurnRequest> = {}) => ({
  ...who,
  payer: 'owner' as const,
  clientTurnId: randomUUID(),
  inputDigest: 'x',
  ...more,
});
/** A complete turn with a number of requests. */
async function turn(l: AiLedger, req: TurnRequest, calls = 1) {
  const admitted = await l.admit(req);
  for (let i = 0; i < calls; i++) await l.settle(await l.reserve(admitted, CALL), METERED);
  await l.endTurn(admitted.id);
}
/** Requests of the past, written directly. */
async function past(count: number, at: string, more: object = {}) {
  await db.aiDispatch.createMany({
    data: Array.from({ length: count }, () => ({
      id: randomUUID(),
      turnId: randomUUID(),
      payer: 'owner',
      userId: randomUUID(),
      ipId: 'earlier',
      provider: 'fake',
      model: 'fake',
      status: 'SETTLED',
      reservedNano: 10n,
      costNano: 1n,
      createdAt: new Date(at),
      ...more,
    })),
  });
}
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: { code?: string }) => error.code,
  );

describe('limits of the owner', () => {
  it('ends a turn at midnight, when its address gets another pseudonym', async () => {
    now = new Date('2026-06-10T23:59:58Z');
    const visitor = await invited();
    const admitted = await ledger.admit(request(visitor));
    expect(await code(ledger.reserve(admitted, CALL))).toBe('ok');
    later(3000);
    expect(await code(ledger.reserve(admitted, CALL))).toBe('AI_BUSY');
    await ledger.endTurn(admitted.id);
    expect(await code(ledger.admit(request(visitor)))).toBe('ok');
  });

  it('allows 50 requests per UTC day across sessions, and again after midnight', async () => {
    const visitor = await invited();
    await past(49, '2026-06-10T00:00:00Z');
    const admitted = await ledger.admit(request(visitor));
    await ledger.reserve(admitted, CALL);
    expect(await code(ledger.reserve(admitted, CALL))).toBe('SPONSOR_LIMIT');
    await ledger.endTurn(admitted.id);
    expect(await code(ledger.admit(request(visitor)))).toBe('SPONSOR_LIMIT');

    now = new Date('2026-06-10T23:59:59.999Z');
    const { code: next } = await ledger.issue({ validForMs: 86_400_000 });
    const guest = { userId: randomUUID(), ipId: 'b' };
    expect(await code(ledger.redeem({ code: next, ...guest }))).toBe('INVITATION_UNAVAILABLE');
    later(1);
    expect(await code(ledger.redeem({ code: next, ...guest }))).toBe('ok');
    expect(await code(turn(ledger, request(guest), 3))).toBe('ok');
  });

  it('allows 500 requests per UTC month across days', async () => {
    const visitor = await invited();
    for (let day = 1; day <= 9; day++) await past(50, `2026-06-0${day}T10:00:00Z`);
    await past(49, '2026-06-10T01:00:00Z');
    // 499 this month, and only one of them is left today as well.
    const relaxed = withLimits({ ownerCallsPerDay: 1000 });
    const admitted = await relaxed.admit(request(visitor));
    await relaxed.reserve(admitted, CALL);
    expect(await code(relaxed.reserve(admitted, CALL))).toBe('SPONSOR_LIMIT');
    await past(500, '2026-05-31T23:59:59Z');
    now = new Date('2026-07-01T00:00:00Z');
    const guest = await invited(relaxed);
    expect(await code(turn(relaxed, request(guest)))).toBe('ok');
  });

  it('allows ten turns per address and day, also in other sessions', async () => {
    const ipId = 'office';
    for (let i = 0; i < 2; i++) {
      const visitor = await invited(ledger, ipId);
      for (let t = 0; t < 5; t++) await turn(ledger, request(visitor));
    }
    const third = await ledger.issue({ validForMs: 60_000 });
    const guest = { userId: randomUUID(), ipId };
    expect(await code(ledger.redeem({ code: third.code, ...guest }))).toBe(
      'INVITATION_UNAVAILABLE',
    );
    expect(await code(ledger.redeem({ code: third.code, ...guest, ipId: 'home' }))).toBe('ok');
  });

  it('spends nothing with a budget of zero, and never more than the budget', async () => {
    const broke = withLimits({ ownerBudgetNano: 0 });
    const { code: unused } = await broke.issue({ validForMs: 60_000 });
    const guest = { userId: randomUUID(), ipId: 'a' };
    expect(await code(broke.redeem({ code: unused, ...guest }))).toBe('INVITATION_UNAVAILABLE');

    // Room for 15 requests of one cent: one invitation, not two.
    const small = withLimits({ ownerBudgetNano: 15 * CENT });
    const visitor = await invited(small);
    expect(await code(small.redeem({ code: unused, ...guest }))).toBe('INVITATION_UNAVAILABLE');
    // The budget is lowered while the invitation is in use.
    const lowered = withLimits({ ownerBudgetNano: 2 * CENT - 1 });
    const admitted = await lowered.admit(request(visitor));
    await lowered.reserve(admitted, CALL);
    expect(await code(lowered.reserve(admitted, CALL))).toBe('SPONSOR_LIMIT');
  });

  it('counts a call that never reported back as spent, for ever', async () => {
    const small = withLimits({ ownerBudgetNano: 15 * CENT });
    const visitor = await invited(small);
    const admitted = await small.admit(request(visitor));
    await small.reserve(admitted, CALL);
    // The process dies here. The slot is free again after the lease, the money is not.
    expect(await code(small.admit(request(visitor)))).toBe('AI_BUSY');
    later(LIMITS.leaseMs);
    expect(await code(small.reserve(admitted, CALL))).toBe('AI_BUSY');
    expect(await code(small.admit(request(visitor)))).toBe('ok');
    expect((await small.report()).ownerSpentUsd).toBe(0.01);
    expect((await small.ownerStatus(visitor)).grant!.turnsLeft).toBe(4);
  });
});

describe('invitations', () => {
  it('hold what they may still need, until their turns are used or they expire', async () => {
    const day = withLimits({ ownerCallsPerDay: 30 });
    const a = await invited(day);
    await invited(day);
    const { code: third } = await day.issue({ validForMs: 86_400_000 });
    const redeem = () => day.redeem({ code: third, userId: randomUUID(), ipId: randomUUID() });
    expect(await code(redeem())).toBe('INVITATION_UNAVAILABLE');
    // Four finished turns of one request each: 4 used + 3 held + 15 held + 15 > 30.
    for (let t = 0; t < 4; t++) await turn(day, request(a));
    expect(await code(redeem())).toBe('INVITATION_UNAVAILABLE');
    // The fifth is running: it no longer counts as left, but may send two more requests.
    const running = await day.admit(request(a));
    await day.reserve(running, CALL);
    const tight = withLimits({ ownerCallsPerDay: 5 + 2 + 15 + 15 - 1 });
    const enough = withLimits({ ownerCallsPerDay: 5 + 2 + 15 + 15 });
    const tryWith = (l: AiLedger) =>
      l.redeem({ code: third, userId: randomUUID(), ipId: randomUUID() });
    expect(await code(tryWith(tight))).toBe('INVITATION_UNAVAILABLE');
    expect(await code(tryWith(enough))).toBe('ok');
  });

  it('let the last turn finish its requests, but not after the grant has expired', async () => {
    const visitor = await invited();
    for (let t = 0; t < 4; t++) await turn(ledger, request(visitor));
    const fifth = await ledger.admit(request(visitor));
    await ledger.reserve(fifth, CALL);
    expect((await ledger.ownerStatus(visitor)).grant).toMatchObject({
      state: 'exhausted',
      turnsLeft: 0,
    });
    await ledger.reserve(fifth, CALL);
    now = new Date(new Date(NOON).getTime() + LIMITS.grantMs);
    expect(await code(ledger.reserve(fifth, CALL))).toBe('AI_BUSY'); // Its lease is over, too.
    expect(await code(ledger.admit(request(visitor)))).toBe('GRANT_EXPIRED');
  });

  it('stop at once when they expire or are revoked in the middle of a turn', async () => {
    const visitor = await invited();
    later(LIMITS.grantMs - 1000);
    const late = await ledger.admit(request(visitor));
    await ledger.reserve(late, CALL);
    later(1000);
    expect(await code(ledger.reserve(late, CALL))).toBe('GRANT_EXPIRED');

    const other = await invited();
    const running = await ledger.admit(request(other));
    await ledger.reserve(running, CALL);
    expect(await ledger.revoke(other.id)).toBe(true);
    expect(await code(ledger.reserve(running, CALL))).toBe('GRANT_EXPIRED');
  });

  it('give a turn back only when none of its requests was sent', async () => {
    const visitor = await invited();
    const admitted = await ledger.admit(request(visitor));
    const left = async () => (await ledger.ownerStatus(visitor)).grant!.turnsLeft;
    const first = await ledger.reserve(admitted, CALL);
    expect(await left()).toBe(4);
    await ledger.release(first);
    expect(await left()).toBe(5);
    const second = await ledger.reserve(admitted, CALL);
    await ledger.settle(second, { kind: 'unknown', reason: 'cancelled', retryAfterMs: null });
    await ledger.release(second);
    const third = await ledger.reserve(admitted, CALL);
    await ledger.release(third);
    expect(await left()).toBe(4);
    expect((await ledger.report()).ownerSpentUsd).toBe(0.01);
  });

  it('are not given back by deleting the session and its conversations', async () => {
    const visitor = await invited();
    await db.demoUser.create({ data: { id: visitor.userId } });
    await turn(ledger, request(visitor));
    await db.demoUser.delete({ where: { id: visitor.userId } });
    expect((await ledger.ownerStatus(visitor)).grant!.turnsLeft).toBe(4);
  });
});

describe('two processes', () => {
  it('share the last request of the day', async () => {
    const [a, b] = [await invited(), await invited()];
    const other = withLimits({}, db2);
    await past(49, '2026-06-10T08:00:00Z');
    const turns: Array<[AiLedger, AdmittedTurn]> = [
      [ledger, await ledger.admit(request(a))],
      [other, await other.admit(request(b))],
    ];
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => {
        const [l, t] = turns[i % 2]!;
        return code(l.reserve(t, CALL));
      }),
    );
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
    expect(results.filter((r) => r === 'SPONSOR_LIMIT')).toHaveLength(5);
  });

  it('share the last turn of an invitation and the redemption of a code', async () => {
    const visitor = await invited();
    const other = withLimits({}, db2);
    for (let t = 0; t < 4; t++) await turn(ledger, request(visitor));
    const last = await Promise.all(
      [ledger, other, ledger, other].map((l) => code(l.admit(request(visitor)))),
    );
    expect(last.filter((r) => r === 'ok')).toHaveLength(1);

    const { code: once } = await ledger.issue({ validForMs: 60_000 });
    const redeemed = await Promise.all(
      [ledger, other, ledger, other].map((l) =>
        code(l.redeem({ code: once, userId: randomUUID(), ipId: randomUUID() })),
      ),
    );
    expect(redeemed.filter((r) => r === 'ok')).toHaveLength(1);
  });

  it('share the persistent rate limits', async () => {
    const limiters = [new RateLimiter(db, clock), new RateLimiter(db2, clock)];
    const limit = [{ bucket: 'test', limit: 5, windowMs: 60_000 }];
    const hits = await Promise.all(
      Array.from({ length: 12 }, (_, i) => code(limiters[i % 2]!.hit('AI_RATE_LIMITED', limit))),
    );
    expect(hits.filter((r) => r === 'ok')).toHaveLength(5);
    later(60_000);
    expect(await code(limiters[0]!.hit('AI_RATE_LIMITED', limit))).toBe('ok');
  });
});

describe('limits of a visitor', () => {
  const connection = (id: string, maxCostNano = 100 * CENT) => ({
    id,
    maxCostNano,
    nextCallNano: 1,
  });
  const byok = (who: { userId: string; ipId: string }, id: string, max?: number) =>
    request(who, { payer: 'visitor', connection: connection(id, max) });

  it('allow 20 requests per connection and 40 per day over all connections', async () => {
    const who = { userId: randomUUID(), ipId: 'home' };
    for (const id of ['one', 'two']) {
      for (let t = 0; t < 6; t++) await turn(ledger, byok(who, id), 3);
      const last = await ledger.admit(byok(who, id));
      await ledger.reserve(last, CALL);
      await ledger.reserve(last, CALL);
      expect(await code(ledger.reserve(last, CALL))).toBe('BYOK_LIMIT');
      await ledger.endTurn(last.id);
      expect(await code(ledger.admit(byok(who, id)))).toBe('BYOK_LIMIT');
    }
    // A new connection, and a new session from the same address, do not start over.
    expect(await code(ledger.admit(byok(who, 'three')))).toBe('BYOK_LIMIT');
    const cleared = { userId: randomUUID(), ipId: 'home' };
    expect(await code(ledger.admit(byok(cleared, 'four')))).toBe('BYOK_LIMIT');
    expect(await code(ledger.admit(byok({ ...who, ipId: 'mobile' }, 'five')))).toBe('BYOK_LIMIT');
    now = new Date('2026-06-11T00:00:00Z');
    expect(await code(ledger.admit(byok(who, 'six')))).toBe('ok');
  });

  it('stop at the amount that the visitor confirmed, counting unknown costs in full', async () => {
    const who = { userId: randomUUID(), ipId: 'home' };
    const admitted = await ledger.admit(byok(who, 'one', 2 * CENT));
    const first = await ledger.reserve(admitted, CALL);
    await ledger.settle(first, { kind: 'unknown', reason: 'timeout', retryAfterMs: null });
    const second = await ledger.reserve(admitted, CALL);
    expect(await code(ledger.reserve(admitted, CALL))).toBe('BYOK_SPENDING_LIMIT');
    await ledger.settle(second, METERED);
    expect(await ledger.connectionUsage('one')).toEqual({
      calls: 2,
      spentNano: CENT + 1000,
      inputTokens: 100,
      outputTokens: 10,
      unknownCalls: 1,
    });
    // A visitor's failure never pauses anybody else.
    expect((await ledger.report()).switches).toEqual([]);
    expect((await ledger.report()).ownerSpentUsd).toBe(0);
  });
});

describe('emergency stops', () => {
  it('a short pause does not replace one that waits for the owner', async () => {
    const visitor = await invited();
    const admitted = await ledger.admit(request(visitor));
    const [a, b] = [await ledger.reserve(admitted, CALL), await ledger.reserve(admitted, CALL)];
    await ledger.settle(a, { kind: 'unknown', reason: 'missing_usage', retryAfterMs: null });
    await ledger.settle(b, { kind: 'unknown', reason: 'rate_limit', retryAfterMs: 5000 });
    later(86_400_000);
    expect((await ledger.ownerStatus(visitor)).reason).toBe('AI_PAUSED');
    await ledger.resume('owner');
    expect((await ledger.ownerStatus(visitor)).reason).not.toBe('AI_PAUSED');
  });

  it('a pause does not cut a longer one short', async () => {
    const visitor = await invited();
    const admitted = await ledger.admit(request(visitor));
    const [a, b] = [await ledger.reserve(admitted, CALL), await ledger.reserve(admitted, CALL)];
    await ledger.settle(a, { kind: 'unknown', reason: 'server', retryAfterMs: null });
    await ledger.settle(b, { kind: 'unknown', reason: 'rate_limit', retryAfterMs: 1000 });
    later(9 * 60_000);
    expect((await ledger.ownerStatus(visitor)).reason).toBe('AI_PAUSED');
    later(60_001);
    expect((await ledger.ownerStatus(visitor)).reason).toBeNull();
  });

  it('a request that the provider does not accept pauses the payments for a while', async () => {
    const visitor = await invited();
    const admitted = await ledger.admit(request(visitor));
    const call = await ledger.reserve(admitted, CALL);
    await ledger.settle(call, { kind: 'unknown', reason: 'rejected', retryAfterMs: null });
    expect((await ledger.ownerStatus(visitor)).reason).toBe('AI_PAUSED');
    later(10 * 60_000 + 1);
    expect((await ledger.ownerStatus(visitor)).reason).toBeNull();
    // Its cost is not "unresolved", but the owner can close it after a look at the account.
    expect(await ledger.unresolved()).toEqual([]);
    expect(await ledger.reconcile('all', null)).toBe(0);
    expect(await ledger.reconcile(call, 0)).toBe(1);
    expect((await ledger.report()).ownerSpentUsd).toBe(0);
  });

  it('are ended together, except one that the owner set for one payer', async () => {
    const visitor = await invited();
    const admitted = await ledger.admit(request(visitor));
    const call = await ledger.reserve(admitted, CALL);
    await ledger.settle(call, { kind: 'unknown', reason: 'auth', retryAfterMs: null });
    await ledger.pause('all', 'test');
    await ledger.pause('visitor', 'test');
    expect(await ledger.resume('all')).toEqual(['visitor']);
    expect((await ledger.ownerStatus(visitor)).reason).toBeNull();
    expect(await ledger.resume('visitor')).toEqual([]);
  });

  it('a cost above its own upper bound stops the payments', async () => {
    const visitor = await invited();
    const admitted = await ledger.admit(request(visitor));
    await ledger.settle(await ledger.reserve(admitted, CALL), {
      ...METERED,
      costNano: CENT + 1,
      breach: 'cost_above_bound',
    });
    expect((await ledger.report()).switches).toMatchObject([
      { scope: 'owner:auto', reason: 'cost_above_bound', until: null },
    ]);
    expect(await code(ledger.reserve(admitted, CALL))).toBe('AI_PAUSED');
  });
});

describe('requests without a confirmed cost', () => {
  const unknown = (reason: string, at = NOON) =>
    past(1, at, { status: 'UNKNOWN', reason, costNano: null, reservedNano: BigInt(CENT) });

  it('stop the payments of the owner when too many are open, until they are reconciled', async () => {
    const visitor = await invited();
    for (let i = 0; i < 9; i++) await unknown('cancelled');
    // Neither of these can have cost the owner anything unexpected.
    await unknown('auth');
    await past(3, NOON, { status: 'UNKNOWN', reason: 'timeout', payer: 'visitor', costNano: null });
    const admitted = await ledger.admit(request(visitor));
    // Older than the lease, so its process is gone: the tenth.
    await past(1, '2026-06-10T11:00:00Z', { status: 'RESERVED', costNano: null });
    expect(await code(ledger.reserve(admitted, CALL))).toBe('AI_PAUSED');
    expect((await ledger.ownerStatus(visitor)).reason).toBe('AI_PAUSED');
    await ledger.endTurn(admitted.id);

    const open = (await ledger.unresolved()).filter((c) => c.payer === 'owner');
    expect(open).toHaveLength(10);
    const crashed = open.find((c) => c.reason === 'no_result')!;
    const before = (await ledger.report()).ownerSpentUsd;
    // The full amount stays the cost, so nothing that was spent disappears from the budget.
    expect(await ledger.reconcile(crashed.id, null)).toBe(1);
    expect((await ledger.report()).ownerSpentUsd).toBe(before);
    expect(await ledger.reconcile(crashed.id, null)).toBe(0);
    expect((await ledger.ownerStatus(visitor)).reason).toBeNull();
    // The provider charged less for this one, which frees the rest.
    expect(await ledger.reconcile(open.find((c) => c.id !== crashed.id)!.id, 1000)).toBe(1);
    expect((await ledger.report()).ownerSpentUsd).toBeCloseTo(before - 0.01 + 0.000001, 9);
    await ledger.reconcile('all', null);
    expect(await ledger.unresolved()).toEqual([]);
  });

  it('of an earlier month do not stop the payments of this one', async () => {
    const visitor = await invited();
    for (let i = 0; i < 10; i++) await unknown('timeout', '2026-05-31T23:59:59Z');
    expect((await ledger.ownerStatus(visitor)).reason).toBeNull();
    expect(await ledger.unresolved()).toHaveLength(10);
  });

  it('can be listed and closed from the command line', async () => {
    await unknown('timeout');
    const [{ id }] = (await ledger.unresolved()) as [{ id: string }];
    process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'];
    const output: string[] = [];
    const cli = (...argv: string[]) => run(argv, (line) => output.push(line));
    expect(await cli('unresolved')).toBe(0);
    expect(output.join('\n')).toContain(`${id}  2026-06-10T12:00:00.000Z  owner`);
    for (const wrong of [
      ['reconcile'],
      ['reconcile', 'x'],
      ['reconcile', 'all', '--usd', '0'],
      // An unset variable in a shell. It must not become a cost of zero.
      ['reconcile', id, '--usd', ''],
    ])
      expect(await cli(...wrong)).toBe(2);
    expect(await cli('reconcile', id, '--usd', '-1').catch(() => 2)).toBe(2);
    expect(await cli('reconcile', id, '--usd', '0.0004')).toBe(0);
    expect(await cli('reconcile', id)).toBe(1);
    expect(await db.aiDispatch.findUnique({ where: { id } })).toMatchObject({
      status: 'SETTLED',
      reason: 'reconciled:timeout',
      costNano: 400_000n,
    });
  });
});
