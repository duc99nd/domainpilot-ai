import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ingestKnowledgeBase } from '@careguide/ai';
import { createPrismaClient, type Database } from '@careguide/database';
import type { AiConnectionInfo, ChatAi } from '@careguide/shared';
import { AiLedger, type AccessLimits } from '../src/access/ledger.js';
import { startFakeUpstream, type FakeUpstream } from './fake-upstream.js';
import {
  Browser,
  WEB_ORIGIN,
  forgetLimits,
  newConversation,
  startApi,
  type RunningApi,
} from './harness.js';

const KB_ROOT = fileURLToPath(new URL('../../../data/knowledge-base', import.meta.url));
const PARKING = 'Is there parking at Moc Lan clinic?';
const HAIKU = 'anthropic/claude-haiku-5.5';
const LUNA = 'openai/gpt-6-luna';

let db: Database;
let fake: FakeUpstream;
/** Like the public site: sign-in only, Turnstile required, no key of the owner at all. */
let hosted: RunningApi;
/** Like an installation of its own: keys may be pasted, and the owner sponsors turns too. */
let own: RunningApi;
let owner: AiLedger;
let address = 0;

const OWNER_KEY = 'sk-fake-owner-91bc';
const from = (api: RunningApi) =>
  new Browser({ base: api.base, headers: { 'x-forwarded-for': `198.51.100.${(address += 1)}` } });
const human = (action = 'connect') => `human:${action}:${randomUUID()}`;
const byok = (c: AiConnectionInfo): ChatAi => ({
  mode: 'byok',
  turnId: randomUUID(),
  connectionId: c.id,
  version: c.version,
});
const ask = (browser: Browser, connection: AiConnectionInfo, text = PARKING) =>
  browser.chat(newConversation(), { text, ai: byok(connection) });

/** Follow the sign-in the way a browser does. Returns the page it ends on. */
async function signIn(browser: Browser, returnTo = 'settings') {
  const started = await browser.aiPost('byok/start', {
    provider: 'openrouter',
    turnstileToken: human(),
    returnTo,
  });
  expect(started.status).toBe(200);
  const url = started.body.url!;
  const consent = await fetch(url, { redirect: 'manual' });
  const callback = new URL(consent.headers.get('location')!);
  const landed = await browser.request(`/ai/byok/callback${callback.search}`);
  return { url: new URL(url), callback, landed };
}

async function connected(browser: Browser, model = LUNA, maxCostUsd = 0.5) {
  await signIn(browser);
  const { connection } = (await browser.ai()).byok;
  const reply = await browser.aiPost('byok/consent', {
    connectionId: connection!.id,
    model,
    maxCostUsd,
    accepted: true,
  });
  expect(reply.status).toBe(200);
  return reply.body.byok.connection!;
}

beforeAll(async () => {
  db = createPrismaClient(process.env['TEST_DATABASE_URL']);
  await ingestKnowledgeBase(db, { root: KB_ROOT, embeddings: null, chunkSize: 700, overlap: 100 });
  fake = await startFakeUpstream();
  owner = new AiLedger(db, { turnsPerInvitation: 5 } as AccessLimits);
  const shared = { AI_TEST_UPSTREAM: fake.url, TRUSTED_PROXY_HOPS: '1', AI_BYOK_ENABLED: 'true' };
  [hosted, own] = await Promise.all([
    startApi(
      { ...shared, TURNSTILE_SITE_KEY: 'fake-site', TURNSTILE_SECRET_KEY: 'fake-secret' },
      4182,
    ),
    startApi(
      {
        ...shared,
        AI_BYOK_MANUAL_KEYS: 'true',
        AI_BYOK_WITHOUT_PROVIDER_LIMIT: 'true',
        AI_SPONSORED_ENABLED: 'true',
        SPONSORED_PROVIDER: 'gateway',
        SPONSORED_BASE_URL: 'https://gateway.example/v1',
        SPONSORED_MODEL: 'owner-model',
        SPONSORED_API_KEY: OWNER_KEY,
        SPONSORED_MONTHLY_BUDGET_USD: '1',
        SPONSORED_INPUT_USD_PER_MTOK: '0.2',
        SPONSORED_OUTPUT_USD_PER_MTOK: '1',
        SPONSORED_PRICE_REVIEWED_ON: new Date().toISOString().slice(0, 10),
        SPONSORED_HARD_CAP_CONFIRMED: 'true',
      },
      4183,
    ),
  ]);
}, 60_000);
afterAll(async () => {
  await Promise.all([hosted?.stop(), own?.stop()]);
  await fake?.close();
  await db.$disconnect();
});
beforeEach(async () => {
  fake.reset();
  await db.$executeRaw`TRUNCATE ai_dispatches, ai_turns, ai_invitations, ai_switches`;
  await forgetLimits(db);
});

describe('sign-in at the provider', () => {
  it('uses PKCE with an exact return address and leaves nothing in the address bar', async () => {
    const browser = from(hosted);
    const { url, landed } = await signIn(browser, 'assistant');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      callback_url: `${WEB_ORIGIN}/api/ai/byok/callback`,
      code_challenge_method: 'S256',
      limit: '1',
      expiration: '1-hour',
    });
    expect(landed.status).toBe(303);
    expect(landed.headers.get('location')).toBe(`${WEB_ORIGIN}/assistant?ai=connected`);
    expect(landed.headers.get('referrer-policy')).toBe('no-referrer');
    expect(landed.headers.get('cache-control')).toBe('no-store');
    const { byok: state } = await browser.ai();
    expect(state.connection).toMatchObject({
      provider: 'openrouter',
      method: 'oauth',
      state: 'connected',
      model: null,
      maxCostUsd: 0,
      credentialLimit: { limitUsd: 1, remainingUsd: 1, reset: null },
    });
    expect(state.providers.map((p) => [p.id, p.methods])).toEqual([['openrouter', ['oauth']]]);
    // Connecting asks no model.
    expect(fake.chats).toHaveLength(0);
  });

  it('refuses a callback that is replayed, foreign, forged or without its code', async () => {
    const browser = from(hosted);
    const { callback } = await signIn(browser);
    const exchanges = () => fake.others.filter((o) => o.path === '/api/v1/auth/keys').length;
    expect(exchanges()).toBe(1);
    const failed = `${WEB_ORIGIN}/settings?ai=failed`;
    const replay = await browser.request(`/ai/byok/callback${callback.search}`);
    expect(replay.headers.get('location')).toBe(failed);

    const start = async (b: Browser) => {
      const { body } = await b.aiPost('byok/start', {
        provider: 'openrouter',
        turnstileToken: human(),
      });
      const consent = await fetch(body.url!, { redirect: 'manual' });
      return new URL(consent.headers.get('location')!);
    };
    const victim = from(hosted);
    const mine = await start(victim);
    const thief = from(hosted);
    await thief.ai();
    for (const [b, search] of [
      [thief, mine.search],
      [victim, '?code=abc&state=forged'],
      [victim, `?code=abc&state=${mine.searchParams.get('state')}x`],
      // Repeated, nested or missing parameters fail like wrong ones, with a page.
      [victim, `${mine.search}&code=other`],
      [victim, `${mine.search}&state=other`],
      [victim, mine.search.replace('code=', 'code[a]=')],
      [victim, `?state=${mine.searchParams.get('state')}`],
      [victim, `?code=${'x'.repeat(513)}&state=${mine.searchParams.get('state')}`],
      [victim, ''],
    ] as const)
      expect((await b.request(`/ai/byok/callback${search}`)).headers.get('location')).toBe(failed);
    expect(exchanges()).toBe(1);
    expect((await thief.ai()).byok.connection).toBeNull();
    // The failed attempts of others did not end the sign-in of the victim.
    const own = await victim.request(`/ai/byok/callback${mine.search}`);
    expect(own.headers.get('location')).toContain('ai=connected');

    // The provider refuses a code that belongs to another verifier.
    const [a, b] = [from(hosted), from(hosted)];
    const [codeOfA, stateOfB] = [await start(a), await start(b)];
    const mixed = `?code=${codeOfA.searchParams.get('code')}&state=${stateOfB.searchParams.get('state')}`;
    expect((await b.request(`/ai/byok/callback${mixed}`)).headers.get('location')).toBe(failed);
    expect((await b.ai()).byok.connection).toBeNull();
  });

  it('needs Turnstile and offers no key field on a hosted site', async () => {
    const browser = from(hosted);
    const start = await browser.aiPost('byok/start', { provider: 'openrouter' });
    expect(start.body.code).toBe('AI_VERIFICATION_FAILED');
    for (const provider of ['openrouter', 'openai']) {
      const pasted = await browser.aiPost('byok/key', { provider, key: 'sk-fake-pasted-key' });
      expect(pasted.body.code).toBe('BYOK_METHOD_UNAVAILABLE');
    }
    const other = await browser.aiPost('byok/start', {
      provider: 'openai',
      turnstileToken: human(),
    });
    expect(other.body.code).toBe('BYOK_METHOD_UNAVAILABLE');
    expect(fake.others.filter((o) => o.host !== 'challenges.cloudflare.com')).toHaveLength(0);
  });
});

describe('paying with an own connection', () => {
  it('works without an invitation and without any key of the owner', async () => {
    const browser = from(hosted);
    const connection = await connected(browser, HAIKU);
    expect(connection).toMatchObject({ state: 'active', model: HAIKU, maxCostUsd: 0.5 });
    const reply = await ask(browser, connection);
    expect(reply.meta).toMatchObject({
      provider: 'openrouter',
      model: HAIKU,
      ai: { mode: 'byok', payer: 'visitor', calls: 2, costUsd: 0.00024 },
    });
    const status = await browser.ai();
    expect(status.sponsored).toMatchObject({ enabled: false, grant: null });
    expect(status.byok.connection!.usage).toEqual({
      calls: 2,
      callLimit: 20,
      reservedUsd: 0.00024,
      inputTokens: 2000,
      outputTokens: 80,
      unknownCalls: 0,
    });
  });

  it('sends nothing before the visitor accepts the costs, and nothing with a limit of zero', async () => {
    const browser = from(hosted);
    await signIn(browser);
    const { connection } = (await browser.ai()).byok;
    expect((await ask(browser, connection!)).error).toContain('BYOK_CONSENT_REQUIRED');
    const consent = (body: object) =>
      browser.aiPost('byok/consent', {
        connectionId: connection!.id,
        model: LUNA,
        maxCostUsd: 0,
        accepted: true,
        ...body,
      });
    expect((await consent({ accepted: false })).status).toBe(400);
    expect((await consent({ model: 'openai/gpt-6-astra' })).body.code).toBe(
      'BYOK_METHOD_UNAVAILABLE',
    );
    expect((await consent({ maxCostUsd: 2 })).body.code).toBe('BYOK_SPENDING_LIMIT');
    const zero = (await consent({})).body.byok.connection!;
    expect((await ask(browser, zero)).error).toContain('BYOK_SPENDING_LIMIT');
    expect(fake.chats).toHaveLength(0);
  });

  it('keeps visitors and the owner apart while their requests overlap', async () => {
    const [a, b, c] = [from(own), from(own), from(own)];
    const keys = { a: 'sk-fake-visitor-aaaa', b: 'sk-fake-visitor-bbbb' };
    const connect = async (browser: Browser, key: string, model: string) => {
      const opened = await browser.aiPost('byok/key', { provider: 'openrouter', key });
      const reply = await browser.aiPost('byok/consent', {
        connectionId: opened.body.byok.connection!.id,
        model,
        maxCostUsd: 0.5,
        accepted: true,
      });
      return reply.body.byok.connection!;
    };
    const ofA = await connect(a, keys.a, HAIKU);
    const ofB = await connect(b, keys.b, LUNA);
    const { code } = await owner.issue({ validForMs: 60_000 });
    expect((await c.aiPost('invitation', { code })).status).toBe(200);

    // Every turn plans, repairs and answers, slowly enough to overlap with the others.
    fake.onChat = (call) => ({
      delayMs: 120,
      pieceMs: 5,
      ...(call.streaming || call.text.includes('Previous tool errors')
        ? {}
        : { tools: [{ name: 'searchProviders', args: { clinicSlug: 'nowhere' } }] }),
    });
    const texts = {
      a: 'Is there parking at Moc Lan clinic? Reference alpha',
      b: 'Is there parking at Moc Lan clinic? Reference bravo',
      c: 'Is there parking at Moc Lan clinic? Reference charlie',
    };
    const sponsored = (text: string) =>
      c.chat(newConversation(), { text, ai: { mode: 'sponsored', turnId: randomUUID() } });
    // Two run at a time, so the pairs overlap in turn.
    for (const pair of [
      () => [ask(a, ofA, texts.a), ask(b, ofB, texts.b)],
      () => [ask(b, ofB, texts.b), sponsored(texts.c)],
      () => [ask(a, ofA, texts.a), sponsored(texts.c)],
    ]) {
      const replies = await Promise.all(pair());
      expect(replies.map((r) => [r.error, r.meta?.ai.calls])).toEqual([
        [null, 3],
        [null, 3],
      ]);
    }
    expect(fake.chats).toHaveLength(18);
    for (const call of fake.chats) {
      const sent = JSON.stringify(call.body);
      const who = sent.includes('alpha') ? 'a' : sent.includes('bravo') ? 'b' : 'c';
      const expected = {
        a: [keys.a, HAIKU, 'openrouter.ai'],
        b: [keys.b, LUNA, 'openrouter.ai'],
        c: [OWNER_KEY, 'owner-model', 'gateway.example'],
      }[who];
      expect([call.credential, call.body['model'], call.host]).toEqual(expected);
      const names = ['alpha', 'bravo', 'charlie'].filter((name) => sent.includes(name));
      expect(names).toHaveLength(1);
      expect(sent).not.toMatch(/sk-fake/);
    }
  });

  it('never falls back to the owner, whose grant stays as it was', async () => {
    const browser = from(own);
    const { code } = await owner.issue({ validForMs: 60_000 });
    await browser.aiPost('invitation', { code });
    const opened = await browser.aiPost('byok/key', {
      provider: 'openrouter',
      key: 'sk-fake-visitor-cccc',
    });
    const consented = await browser.aiPost('byok/consent', {
      connectionId: opened.body.byok.connection!.id,
      model: LUNA,
      maxCostUsd: 0.5,
      accepted: true,
    });
    const connection = consented.body.byok.connection!;
    fake.onChat = () => ({ status: 401 });
    const failed = await ask(browser, connection);
    expect(failed.meta).toMatchObject({ provider: 'openrouter→rules', mock: true });
    const blocked = await ask(browser, connection);
    expect(blocked.error).toContain('BYOK_CREDENTIAL_REJECTED');
    await browser.aiPost('byok/disconnect');
    expect((await ask(browser, connection)).error).toContain('BYOK_NOT_CONNECTED');
    expect(fake.chats.map((c) => c.credential)).toEqual(['sk-fake-visitor-cccc']);
    const status = await browser.ai();
    expect(status.sponsored).toMatchObject({ reason: null, grant: { turnsLeft: 5 } });
  });

  it('is not stopped by an empty budget or a paused mode of the owner', async () => {
    await owner.pause('owner', 'test');
    const browser = from(hosted);
    expect((await ask(browser, await connected(browser))).error).toBeNull();
    await owner.pause('visitor', 'test');
    expect((await browser.ai()).byok.reason).toBe('AI_PAUSED');
    const { connection } = (await browser.ai()).byok;
    expect((await ask(browser, connection!)).error).toContain('AI_PAUSED');
    expect(fake.chats).toHaveLength(2);
  });

  it('cannot use a connection of another session', async () => {
    const [a, b] = [from(hosted), from(hosted)];
    const connection = await connected(a);
    expect((await ask(b, connection)).error).toContain('BYOK_NOT_CONNECTED');
    for (const path of ['byok/test', 'byok/consent'])
      expect(
        (
          await b.aiPost(path, {
            connectionId: connection.id,
            ...(path === 'byok/consent' ? { model: LUNA, maxCostUsd: 0.1, accepted: true } : {}),
          })
        ).body.code,
      ).toBe('BYOK_NOT_CONNECTED');
    // Disconnecting only ever concerns the caller.
    await b.aiPost('byok/disconnect');
    expect((await a.ai()).byok.connection!.id).toBe(connection.id);
    expect(fake.chats).toHaveLength(0);
  });

  it('starts a new context for another model and stops running requests on disconnect', async () => {
    const browser = from(hosted);
    const first = await connected(browser);
    const id = newConversation();
    await browser.chat(id, { text: PARKING, ai: byok(first) });
    const { body } = await browser.aiPost('byok/consent', {
      connectionId: first.id,
      model: HAIKU,
      maxCostUsd: 0.5,
      accepted: true,
    });
    const second = body.byok.connection!;
    expect(second.version).toBe(2);
    for (const ai of [byok(first), byok(second)])
      expect((await browser.chat(id, { text: 'And on Sunday?', ai })).error).toContain(
        'AI_CONVERSATION_MODE',
      );
    expect(fake.chats).toHaveLength(2);

    fake.onChat = (call) => (call.streaming ? { answer: 'word '.repeat(300), pieceMs: 20 } : {});
    const running = ask(browser, second);
    await expect.poll(() => fake.chats.filter((c) => c.streaming).length).toBe(2);
    await browser.aiPost('byok/disconnect');
    expect((await running).error).toBe('PROVIDER_UNREACHABLE');
    await expect.poll(() => fake.chats.at(-1)!.cancelled).toBe(true);
  });

  it('stops a running answer when another model or amount is accepted', async () => {
    const browser = from(hosted);
    const first = await connected(browser);
    fake.onChat = (call) => (call.streaming ? { answer: 'word '.repeat(300), pieceMs: 20 } : {});
    const running = ask(browser, first);
    await expect.poll(() => fake.chats.filter((c) => c.streaming).length).toBe(1);
    // The same model with a lower amount is another consent too.
    const { body } = await browser.aiPost('byok/consent', {
      connectionId: first.id,
      model: LUNA,
      maxCostUsd: 0.1,
      accepted: true,
    });
    expect((await running).error).toBe('PROVIDER_UNREACHABLE');
    await expect.poll(() => fake.chats.at(-1)!.cancelled).toBe(true);
    const second = body.byok.connection!;
    expect(second).toMatchObject({ version: 2, maxCostUsd: 0.1, state: 'active' });
    fake.onChat = () => undefined;
    await expect.poll(async () => (await ask(browser, second)).error).toBeNull();
    expect((await browser.ai()).byok.connection!.usage).toMatchObject({ unknownCalls: 1 });
  });

  it('offers no provider that states no limit, unless the installation allows it', async () => {
    const browser = from(hosted);
    expect((await browser.ai()).byok.providers.map((p) => p.id)).toEqual(['openrouter']);
    expect((await from(own).ai()).byok.providers.map((p) => p.id)).toEqual([
      'openrouter',
      'openai',
    ]);
    // A key without a limit at the provider can be connected, but not used.
    fake.keyLimit = () => null;
    await signIn(browser);
    const { connection } = (await browser.ai()).byok;
    expect(connection!.credentialLimit).toBeNull();
    const reply = await browser.aiPost('byok/consent', {
      connectionId: connection!.id,
      model: LUNA,
      maxCostUsd: 0.1,
      accepted: true,
    });
    expect([reply.status, reply.body.code]).toEqual([409, 'BYOK_PROVIDER_LIMIT']);
    expect((await ask(browser, connection!)).error).toContain('BYOK_CONSENT_REQUIRED');
    expect(fake.chats).toHaveLength(0);
  });

  it('checks the credential for free and forgets a revoked one', async () => {
    const browser = from(own);
    const key = 'sk-fake-visitor-dddd';
    const opened = await browser.aiPost('byok/key', { provider: 'openai', key });
    const { id } = opened.body.byok.connection!;
    expect((await browser.aiPost('byok/test', { connectionId: id })).status).toBe(200);
    fake.revoked.add(key);
    const refused = await browser.aiPost('byok/test', { connectionId: id });
    expect(refused.body.code).toBe('BYOK_CREDENTIAL_REJECTED');
    expect((await browser.ai()).byok.connection).toBeNull();
    const again = await browser.aiPost('byok/key', { provider: 'openai', key });
    expect(again.body).toEqual({
      code: 'BYOK_CREDENTIAL_REJECTED',
      message: 'The request was refused',
    });
    expect(fake.chats).toHaveLength(0);
    expect(fake.others.every((o) => o.path === '/v1/models')).toBe(true);
  });
});

describe('secrecy', () => {
  it('leaves a credential in no reply, log line or table, even when the provider repeats it', async () => {
    const key = 'sk-fake-SENTINEL-5d1e9c';
    const browser = from(own);
    const replies: unknown[] = [];
    const opened = await browser.aiPost('byok/key', { provider: 'openrouter', key });
    const consented = await browser.aiPost('byok/consent', {
      connectionId: opened.body.byok.connection!.id,
      model: LUNA,
      maxCostUsd: 0.5,
      accepted: true,
    });
    const connection = consented.body.byok.connection!;
    replies.push(opened, consented);
    fake.onChat = (call) => (call.streaming ? { errorAfter: 2 } : {});
    replies.push(await ask(browser, connection));
    await forgetLimits(db);
    // Long enough for the pause after the first failure is not needed: a new connection.
    const second = await browser.aiPost('byok/key', { provider: 'openrouter', key });
    const accepted = await browser.aiPost('byok/consent', {
      connectionId: second.body.byok.connection!.id,
      model: LUNA,
      maxCostUsd: 0.5,
      accepted: true,
    });
    fake.onChat = () => ({ status: 401, raw: `{"error":{"message":"bad key ${key}"}}` });
    replies.push(second, accepted, await ask(browser, accepted.body.byok.connection!));
    // A parser likes to quote the place of the mistake.
    const broken = await fetch(`${own.base}/ai/byok/key`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: WEB_ORIGIN },
      body: `{"provider":"openrouter","key":${key}}`,
    });
    expect([broken.status, await broken.json()]).toEqual([
      400,
      { code: 'VALIDATION_FAILED', message: 'The body is not valid JSON' },
    ]);
    replies.push(await browser.ai(), browser.cookie);
    expect(fake.chats.every((c) => c.credential === key)).toBe(true);
    expect(fake.chats).toHaveLength(3);

    expect(JSON.stringify(replies)).not.toContain('SENTINEL');
    expect(own.output()).not.toContain('SENTINEL');
    const tables = await db.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    for (const { table_name } of tables) {
      const [{ found }] = await db.$queryRawUnsafe<[{ found: bigint }]>(
        `SELECT count(*) AS found FROM "${table_name}" t WHERE t::text LIKE '%SENTINEL%'`,
      );
      expect([table_name, Number(found)]).toEqual([table_name, 0]);
    }
  });

  it('forgets connections when the process restarts', async () => {
    const env = {
      AI_TEST_UPSTREAM: fake.url,
      AI_BYOK_ENABLED: 'true',
      AI_BYOK_MANUAL_KEYS: 'true',
    };
    const browser = new Browser({ base: 'http://127.0.0.1:4184/api' });
    let api = await startApi(env, 4184);
    const opened = await browser.aiPost('byok/key', {
      provider: 'openrouter',
      key: 'sk-fake-visitor-eeee',
    });
    expect(opened.body.byok.connection).not.toBeNull();
    await api.stop();
    api = await startApi(env, 4184);
    try {
      expect((await browser.ai()).byok.connection).toBeNull();
    } finally {
      await api.stop();
    }
  });
});
