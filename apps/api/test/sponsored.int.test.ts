import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ingestKnowledgeBase } from '@careguide/ai';
import { createPrismaClient, type Database } from '@careguide/database';
import { AiLedger, type AccessLimits } from '../src/access/ledger.js';
import { startFakeUpstream, type FakeUpstream } from './fake-upstream.js';
import { Browser, forgetLimits, newConversation, startApi, type RunningApi } from './harness.js';

const KB_ROOT = fileURLToPath(new URL('../../../data/knowledge-base', import.meta.url));
const OWNER_KEY = 'sk-fake-owner-7f3a';
const PARKING = 'Is there parking at Moc Lan clinic?';

let db: Database;
let fake: FakeUpstream;
let api: RunningApi;
/** Only used to issue and to stop, like the command line of the owner. */
let owner: AiLedger;
let address = 0;

const visitor = () =>
  new Browser({ headers: { 'x-forwarded-for': `6.6.6.6, 203.0.113.${(address += 1)}` } });
const human = (action = 'redeem') => `human:${action}:${randomUUID()}`;
const paid = (turnId: string = randomUUID()) => ({ mode: 'sponsored' as const, turnId });
const ownerCalls = () => fake.chats.filter((c) => c.credential === OWNER_KEY).length;

async function invited(browser = visitor()) {
  const { code, id } = await owner.issue({ validForMs: 60_000 });
  const reply = await browser.aiPost('invitation', { code, turnstileToken: human() });
  expect(reply.status).toBe(200);
  return { browser, code, id, status: reply.body };
}

beforeAll(async () => {
  db = createPrismaClient(process.env['TEST_DATABASE_URL']);
  await ingestKnowledgeBase(db, { root: KB_ROOT, embeddings: null, chunkSize: 700, overlap: 100 });
  fake = await startFakeUpstream();
  owner = new AiLedger(db, { turnsPerInvitation: 5 } as AccessLimits);
  api = await startApi({
    AI_TEST_UPSTREAM: fake.url,
    TRUSTED_PROXY_HOPS: '1',
    AI_SPONSORED_ENABLED: 'true',
    SPONSORED_PROVIDER: 'openrouter',
    SPONSORED_MODEL: 'openai/gpt-6-luna',
    SPONSORED_API_KEY: OWNER_KEY,
    SPONSORED_MONTHLY_BUDGET_USD: '1',
    TURNSTILE_SITE_KEY: 'fake-site',
    TURNSTILE_SECRET_KEY: 'fake-secret',
    AI_CALL_TIMEOUT_MS: '4000',
  });
}, 60_000);
afterAll(async () => {
  await api?.stop();
  await fake?.close();
  await db.$disconnect();
});
beforeEach(async () => {
  fake.reset();
  await db.$executeRaw`TRUNCATE ai_dispatches, ai_turns, ai_invitations, ai_switches`;
  await forgetLimits(db);
});

describe('invitation', () => {
  it('starts one grant that reloads, new tabs and other domains do not renew', async () => {
    const { browser, code, status } = await invited();
    expect(status.sponsored).toMatchObject({
      reason: null,
      model: 'GPT-6 Luna',
      grant: { state: 'active', turnsLeft: 5, turnLimit: 5 },
    });
    const { expiresAt } = status.sponsored.grant!;
    const minutes = (Date.parse(expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14.8);
    expect(minutes).toBeLessThanOrEqual(15);

    await browser.chat(newConversation(), { text: PARKING, ai: paid() });
    await browser.chat(newConversation(), { domain: 'store', text: 'Do you have USB hubs?' });
    // The same code typed again shows the same grant.
    const again = await browser.aiPost('invitation', { code, turnstileToken: human() });
    expect(again.body.sponsored.grant).toEqual({
      state: 'active',
      turnsLeft: 4,
      turnLimit: 5,
      expiresAt,
    });
    expect((await browser.ai()).sponsored.grant!.turnsLeft).toBe(4);
  });

  it('works for one of two visitors who redeem it at the same moment', async () => {
    const { code } = await owner.issue({ validForMs: 60_000 });
    const replies = await Promise.all(
      [visitor(), visitor(), visitor()].map((b) =>
        b.aiPost('invitation', { code, turnstileToken: human() }),
      ),
    );
    expect(replies.map((r) => r.status).sort()).toEqual([200, 404, 404]);
    expect(replies.find((r) => r.status === 404)!.body.code).toBe('INVITATION_INVALID');
  });

  it('refuses unknown, expired and revoked codes with the same reply', async () => {
    const expired = await owner.issue({ validForMs: -1 });
    const revoked = await owner.issue({ validForMs: 60_000 });
    await owner.revoke(revoked.id);
    const browser = visitor();
    for (const code of ['AAAAA-BBBBB-CCCCC-DDDDD-EEEEE', expired.code, revoked.code])
      expect(await browser.aiPost('invitation', { code, turnstileToken: human() })).toEqual({
        status: 404,
        body: { code: 'INVITATION_INVALID', message: 'The request was refused' },
      });
  });

  it('needs a fresh Turnstile token for this site and this action', async () => {
    const { code } = await owner.issue({ validForMs: 60_000 });
    const used = human();
    const first = await visitor().aiPost('invitation', {
      code: 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
      turnstileToken: used,
    });
    expect(first.body.code).toBe('INVITATION_INVALID');
    for (const turnstileToken of [
      undefined,
      'forged',
      used,
      human('connect'),
      `${human()}@evil.example`,
    ]) {
      const reply = await visitor().aiPost('invitation', { code, turnstileToken });
      expect(reply).toMatchObject({ status: 403, body: { code: 'AI_VERIFICATION_FAILED' } });
    }
    expect(await db.aiInvitation.count({ where: { redeemedAt: { not: null } } })).toBe(0);
  });

  it('refuses writes without the token of the page or from another site', async () => {
    const { code } = await owner.issue({ validForMs: 60_000 });
    const browser = visitor();
    const body = { code, turnstileToken: human() };
    await browser.ai();
    const missing = await browser.request('/ai/invitation', { body });
    expect([missing.status, await missing.json()]).toMatchObject([403, { code: 'AI_CSRF' }]);
    const foreign = await visitor().ai();
    const forged = await browser.request('/ai/invitation', {
      body,
      headers: { 'x-csrf-token': foreign.csrfToken },
    });
    expect(forged.status).toBe(403);
    const crossSite = await browser.request('/ai/invitation', {
      body,
      headers: {
        'x-csrf-token': (await browser.ai()).csrfToken,
        origin: 'https://evil.example',
      },
    });
    expect(crossSite.status).toBe(403);
  });

  it('is not used up while the owner cannot fund all of its turns', async () => {
    // Three invitations hold 45 of the 50 requests of the day; a fourth needs 15.
    for (let i = 0; i < 3; i++) await invited();
    const { code } = await owner.issue({ validForMs: 60_000 });
    const browser = visitor();
    const reply = await browser.aiPost('invitation', { code, turnstileToken: human() });
    expect(reply).toMatchObject({ status: 503, body: { code: 'INVITATION_UNAVAILABLE' } });
    expect((await browser.ai()).sponsored.reason).toBe('INVITATION_UNAVAILABLE');
    // Room again as soon as one of them expires.
    const [first] = await db.aiInvitation.findMany({
      where: { redeemedAt: { not: null } },
      take: 1,
    });
    await db.aiInvitation.update({
      where: { id: first!.id },
      data: { grantExpiresAt: new Date(Date.now() - 1) },
    });
    const retry = await browser.aiPost('invitation', { code, turnstileToken: human() });
    expect(retry.status).toBe(200);
  });

  it('is unavailable without a spending limit at the provider', async () => {
    // Another process, because this one remembers a good answer for a minute.
    fake.keyLimit = () => null;
    const other = await startApi(
      {
        AI_TEST_UPSTREAM: fake.url,
        AI_SPONSORED_ENABLED: 'true',
        SPONSORED_PROVIDER: 'openrouter',
        SPONSORED_MODEL: 'openai/gpt-6-luna',
        SPONSORED_API_KEY: OWNER_KEY,
        SPONSORED_MONTHLY_BUDGET_USD: '1',
      },
      4181,
    );
    try {
      const browser = new Browser({ base: other.base });
      await browser.ai();
      // Opening a page asks nobody. The first use does, before the code is used up.
      expect(fake.others).toHaveLength(0);
      const { code, id } = await owner.issue({ validForMs: 60_000 });
      expect((await browser.aiPost('invitation', { code })).body.code).toBe('AI_MODE_DISABLED');
      expect((await browser.ai()).sponsored.reason).toBe('AI_MODE_DISABLED');
      const { redeemedAt } = await db.aiInvitation.findUniqueOrThrow({ where: { id } });
      expect(redeemedAt).toBeNull();
    } finally {
      await other.stop();
    }
  });
});

describe('sponsored turns', () => {
  it('sends the request to one model with fixed limits and reports the real cost', async () => {
    const { browser } = await invited();
    const reply = await browser.chat(newConversation(), { text: PARKING, ai: paid() });
    expect(reply.text).toContain('stand-in model');
    expect(reply.meta).toMatchObject({
      provider: 'openrouter',
      model: 'openai/gpt-6-luna',
      mock: false,
      execution: { planner: 'llm', answer: 'llm', fallback: null },
      ai: { mode: 'sponsored', payer: 'owner', calls: 2, costUsd: 0.00024 },
    });
    expect(fake.chats).toHaveLength(2);
    for (const call of fake.chats) {
      expect(call.host + call.path).toBe('openrouter.ai/api/v1/chat/completions');
      expect(call.credential).toBe(OWNER_KEY);
      expect(call.body).toMatchObject({
        model: 'openai/gpt-6-luna',
        max_tokens: 512,
        reasoning: { effort: 'none' },
        provider: {
          only: ['openai'],
          allow_fallbacks: false,
          require_parameters: true,
          max_price: { prompt: 0.125, completion: 0.5 },
        },
      });
    }
    const rows = await db.aiDispatch.findMany();
    expect(rows.map((r) => [r.status, Number(r.costNano)])).toEqual([
      ['SETTLED', 120_000],
      ['SETTLED', 120_000],
    ]);
    expect(rows.every((r) => r.reservedNano > r.costNano!)).toBe(true);
  });

  it('gives exactly five turns; the fifth may use three requests, the sixth sends none', async () => {
    const { browser } = await invited();
    const id = newConversation();
    for (let turn = 1; turn <= 5; turn++) {
      if (turn === 5)
        fake.onChat = (call) =>
          call.streaming || call.text.includes('Previous tool errors')
            ? undefined
            : { tools: [{ name: 'searchProviders', args: { clinicSlug: 'nowhere' } }] };
      const reply = await browser.chat(id, { text: PARKING, ai: paid() });
      expect(reply.error).toBeNull();
      expect(reply.meta!.ai.calls).toBe(turn === 5 ? 3 : 2);
      expect((await browser.ai()).sponsored.grant!.turnsLeft).toBe(5 - turn);
    }
    expect(ownerCalls()).toBe(11);
    await forgetLimits(db);
    const sixth = await browser.chat(id, { text: PARKING, ai: paid() });
    expect(sixth.status).toBe(403);
    expect(sixth.error).toContain('GRANT_EXHAUSTED');
    expect(ownerCalls()).toBe(11);
    expect((await browser.ai()).sponsored.grant).toMatchObject({
      state: 'exhausted',
      turnsLeft: 0,
    });
    // The demo mode goes on, in a conversation of its own.
    const demo = await browser.chat(newConversation(), { text: PARKING });
    expect(demo.meta!.ai).toEqual({ mode: 'demo', payer: 'none', calls: 0, costUsd: 0 });
    expect(ownerCalls()).toBe(11);
  });

  it('counts no turn for refusals of the guard and for buttons', async () => {
    const { browser } = await invited();
    const id = newConversation();
    const guarded = await browser.chat(id, {
      text: 'My child is unconscious and not breathing',
      ai: paid(),
    });
    expect(guarded.meta!.ai).toEqual({ mode: 'sponsored', payer: 'none', calls: 0, costUsd: 0 });
    const button = await browser.chat(id, {
      action: { type: 'my_appointments' } as never,
      ai: paid(),
    });
    expect(button.meta?.ai.calls ?? 0).toBe(0);
    expect(fake.chats).toHaveLength(0);
    expect((await browser.ai()).sponsored.grant!.turnsLeft).toBe(5);
  });

  it('recognises a submission that is delivered twice', async () => {
    const { browser } = await invited();
    const id = newConversation();
    const ai = paid();
    fake.onChat = () => ({ delayMs: 300 });
    const [a, b] = await Promise.all([
      browser.chat(id, { text: PARKING, ai }),
      browser.chat(id, { text: PARKING, ai }),
    ]);
    const refused = a.status === 200 ? b : a;
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(refused.error).toContain('AI_TURN_IN_PROGRESS');
    expect(ownerCalls()).toBe(2);
    expect((await browser.chat(id, { text: PARKING, ai })).error).toContain('AI_TURN_DUPLICATE');
    const other = await browser.chat(id, { text: 'Something else', ai });
    expect(other.error).toContain('AI_TURN_KEY_REUSED');
    expect(ownerCalls()).toBe(2);
    // Only the accepted submission was stored.
    expect(await db.message.count({ where: { conversationId: id, role: 'user' } })).toBe(1);
  });

  it('runs one turn per session and two in total', async () => {
    const [a, b, c] = [await invited(), await invited(), await invited()];
    fake.onChat = () => ({ delayMs: 400 });
    const turn = (v: { browser: Browser }) =>
      v.browser.chat(newConversation(), { text: PARKING, ai: paid() });
    const replies = await Promise.all([turn(a), turn(a), turn(b), turn(c)]);
    expect(replies.filter((r) => r.status === 200)).toHaveLength(2);
    const busy = replies.filter((r) => r.status === 429);
    expect(busy).toHaveLength(2);
    for (const reply of busy) {
      expect(reply.error).toContain('AI_BUSY');
      expect(reply.retryAfter).toBeGreaterThan(0);
    }
  });

  it('keeps the reservation after Stop, without stopping the mode for others', async () => {
    const { browser } = await invited();
    fake.onChat = (call) => (call.streaming ? { answer: 'a '.repeat(200), pieceMs: 20 } : {});
    const abort = new AbortController();
    const running = browser.chat(newConversation(), { text: PARKING, ai: paid() }, abort.signal);
    await expect.poll(() => fake.chats.filter((c) => c.streaming).length).toBe(1);
    abort.abort();
    await expect(running).rejects.toThrow();
    await expect.poll(() => fake.chats.at(-1)!.cancelled).toBe(true);
    await expect
      .poll(() => db.aiDispatch.findMany({ orderBy: { createdAt: 'asc' } }))
      .toMatchObject([{ status: 'SETTLED' }, { status: 'UNKNOWN', reason: 'cancelled' }]);
    const status = await browser.ai();
    expect(status.sponsored).toMatchObject({ reason: null, grant: { turnsLeft: 4 } });
  });

  it('stops between two requests of a turn when the owner pulls the switch', async () => {
    const { browser } = await invited();
    fake.onChat = (call) => {
      if (!call.streaming) return { delayMs: 300 };
    };
    const running = browser.chat(newConversation(), { text: PARKING, ai: paid() });
    await expect.poll(() => fake.chats.length).toBe(1);
    await owner.pause('all', 'test');
    const reply = await running;
    expect(fake.chats).toHaveLength(1);
    // The plan of the model was used, but no second request left: the reply is a template.
    expect(reply.meta).toMatchObject({
      provider: 'openrouter→rules',
      degraded: true,
      ai: { calls: 1, payer: 'owner' },
    });
    expect((await browser.ai()).sponsored.reason).toBe('AI_PAUSED');
    const next = await browser.chat(newConversation(), { text: PARKING, ai: paid() });
    expect(next).toMatchObject({ status: 503 });
    expect(next.error).toContain('AI_PAUSED');
    expect((await browser.chat(newConversation(), { text: PARKING })).error).toBeNull();
    await owner.resume('all');
    expect((await browser.ai()).sponsored.reason).toBeNull();
  });

  it.each([
    ['401', { status: 401 }, 'auth', true],
    ['402', { status: 402 }, 'payment', true],
    [
      '429 for an empty balance',
      { status: 429, raw: '{"error":{"code":"insufficient_quota"}}' },
      'payment',
      true,
    ],
    ['429', { status: 429, headers: { 'retry-after': '7' } }, 'rate_limit', false],
    ['500', { status: 500 }, 'server', false],
    ['a timeout', { delayMs: 6000 }, 'timeout', false],
    ['a reply without usage', { usage: null }, 'missing_usage', true],
    ['another model', { model: 'openai/gpt-6-astra' }, 'model_mismatch', true],
    ['a cost above the reservation', { usage: { cost: 0.5 } }, 'cost_above_bound', true],
    ['more tokens than allowed', { usage: { prompt_tokens: 5000 } }, 'tokens_above_limit', true],
    ['a redirect', { redirect: 'http://127.0.0.1:1/elsewhere' }, 'network', false],
  ])(
    'pauses the owner’s payments after %s and keeps the amount',
    async (_, fail, reason, forever) => {
      const { browser } = await invited();
      fake.onChat = () => fail;
      const reply = await browser.chat(newConversation(), { text: PARKING, ai: paid() });
      expect(reply.error).toBeNull();
      // No retry, no second provider: one request, then the rules answer and say so.
      expect(fake.chats).toHaveLength(1);
      expect(reply.meta!.ai).toMatchObject({ calls: 1 });
      const [row] = await db.aiDispatch.findMany();
      expect(row).toMatchObject({ reason });
      // A reported cost is kept, also when it should not be possible.
      if (reason === 'cost_above_bound')
        expect(row).toMatchObject({ status: 'SETTLED', costNano: 500_000_000n });
      else if (reason === 'tokens_above_limit')
        expect(row).toMatchObject({ status: 'SETTLED', costNano: 120_000n, inputTokens: 5000 });
      else expect(row).toMatchObject({ status: 'UNKNOWN', costNano: null });
      const stop = await db.aiSwitch.findUniqueOrThrow({ where: { scope: 'owner:auto' } });
      expect(stop.until === null).toBe(forever);
      expect((await browser.ai()).sponsored).toMatchObject({
        reason: 'AI_PAUSED',
        grant: { turnsLeft: 4 },
      });
    },
  );

  it('goes on for others when the provider refuses the content of one message', async () => {
    const { browser } = await invited();
    fake.onChat = () => ({ status: 403 });
    const flagged = await browser.chat(newConversation(), { text: PARKING, ai: paid() });
    expect(flagged.meta).toMatchObject({ degraded: true, ai: { calls: 1 } });
    fake.onChat = () => undefined;
    expect(await db.aiSwitch.count()).toBe(0);
    const next = await browser.chat(newConversation(), { text: PARKING, ai: paid() });
    expect(next.meta!.ai.calls).toBe(2);
  });

  it('answers in the demo mode only while the ledger cannot be used', async () => {
    const { browser } = await invited();
    await db.$executeRaw`ALTER TABLE ai_turns RENAME TO ai_turns_away`;
    try {
      expect((await browser.ai()).sponsored.reason).toBe('AI_STORE_UNAVAILABLE');
      const refused = await browser.chat(newConversation(), { text: PARKING, ai: paid() });
      expect(refused).toMatchObject({ status: 503 });
      expect(refused.error).toContain('AI_STORE_UNAVAILABLE');
      expect((await browser.chat(newConversation(), { text: PARKING })).error).toBeNull();
    } finally {
      await db.$executeRaw`ALTER TABLE ai_turns_away RENAME TO ai_turns`;
    }
    expect(fake.chats).toHaveLength(0);
  });

  it('shows a broken reply as it is and adds no second one', async () => {
    const { browser } = await invited();
    fake.onChat = (call) => (call.streaming ? { breakAfter: 4, pieceMs: 20 } : {});
    const reply = await browser.chat(newConversation(), { text: PARKING, ai: paid() });
    expect(reply.text.trim()).toBe('This text comes from');
    expect(reply.meta!.execution).toMatchObject({ answer: 'llm', fallback: 'partial_answer' });
    expect(reply.card('notice')).toMatchObject({ kind: 'degraded' });
    expect(fake.chats).toHaveLength(2);
  });

  it('keeps a conversation with the payer who started it', async () => {
    const { browser } = await invited();
    const sponsored = newConversation();
    await browser.chat(sponsored, { text: PARKING, ai: paid() });
    const demo = newConversation();
    await browser.chat(demo, { text: PARKING });
    const calls = fake.chats.length;
    expect((await browser.chat(sponsored, { text: 'And on Sunday?' })).error).toContain(
      'AI_CONVERSATION_MODE',
    );
    const switched = await browser.chat(demo, { text: 'And on Sunday?', ai: paid() });
    expect(switched.error).toContain('AI_CONVERSATION_MODE');
    expect(fake.chats).toHaveLength(calls);
  });

  it('refuses a forged mode, model or payer', async () => {
    const { browser } = await invited();
    for (const ai of [
      { mode: 'owner', turnId: randomUUID() },
      { ...paid(), model: 'openai/gpt-6-astra' },
      { ...paid(), payer: 'visitor' },
      { mode: 'sponsored' },
    ])
      expect(
        (await browser.chat(newConversation(), { text: PARKING, ai: ai as never })).status,
      ).toBe(400);
    const stranger = await visitor().chat(newConversation(), { text: PARKING, ai: paid() });
    expect(stranger.error).toContain('GRANT_REQUIRED');
    expect(fake.chats).toHaveLength(0);
  });
});
