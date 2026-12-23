import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ingestKnowledgeBase } from '@careguide/ai';
import {
  createPrismaClient,
  maintainDemo,
  missingData,
  seedDatabase,
  type Database,
} from '@careguide/database';
import { forgetLimits, startApi, type RunningApi } from './harness.js';

/** The API as on a public site, and the daily upkeep of its database. */
const KB_ROOT = fileURLToPath(new URL('../../../data/knowledge-base', import.meta.url));
const DAY = 86_400_000;
const HOST = '127.0.0.1:3177';
const ORIGIN = `http://${HOST}`;

let db: Database;
let api: RunningApi;
beforeAll(async () => {
  db = createPrismaClient(process.env['TEST_DATABASE_URL']);
  await seedDatabase(db);
  await ingestKnowledgeBase(db, { root: KB_ROOT, embeddings: null, chunkSize: 700, overlap: 100 });
  api = await startApi(
    {
      PUBLIC_MODE: 'true',
      WEB_ORIGIN: ORIGIN,
      SESSION_SECRET: 'public-tests-only-session-secret-0123456789',
      ALLOW_FAILURE_SIMULATION: 'false',
      TRUSTED_PROXY_HOPS: '1',
      CHAT_RATE_LIMIT_PER_MINUTE: '5',
    },
    4185,
  );
}, 60_000);
afterAll(async () => {
  await api?.stop();
  await db.$disconnect();
});
beforeEach(() => forgetLimits(db));

/** A request as it arrives from the web app. */
const send = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  fetch(`${api.base}${path}`, {
    redirect: 'manual',
    ...init,
    headers: {
      'x-forwarded-host': HOST,
      'x-forwarded-for': '203.0.113.7',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  });
const chat = (cookie: string, headers: Record<string, string> = {}, text = 'Hello') =>
  send('/chat', {
    method: 'POST',
    headers: { cookie, origin: ORIGIN, ...headers },
    body: JSON.stringify({ conversationId: randomUUID(), locale: 'en', text }),
  });
async function newSession(ip = '203.0.113.7') {
  const response = await send('/ai/status', { headers: { 'x-forwarded-for': ip } });
  return response.headers.get('set-cookie')!;
}
const cookieOf = async (ip?: string) => (await newSession(ip)).split(';')[0]!;

describe('public mode', () => {
  it('answers only for its own address, except the liveness probe', async () => {
    expect((await send('/clinics')).status).toBe(200);
    for (const headers of [
      { 'x-forwarded-host': 'domainpilot.onrender.example' },
      { 'x-forwarded-host': '' },
    ])
      expect((await send('/clinics', { headers })).status).toBe(421);
    expect((await fetch(`${api.base}/health`)).status).toBe(200);
  });

  it('refuses writes that no own page has sent', async () => {
    const cookie = await cookieOf();
    for (const origin of ['https://evil.example', 'null', ''])
      expect((await chat(cookie, { origin })).status).toBe(403);
    expect((await chat(cookie, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await chat(cookie)).status).toBe(200);
  });

  it('protects its cookie and forbids caching', async () => {
    const cookie = await newSession();
    expect(cookie).toMatch(/^__Host-cg_session=/);
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/'])
      expect(cookie).toContain(attribute);
    expect(cookie).not.toContain('Domain');
    const response = await send('/conversations?domain=store');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-powered-by')).toBeNull();
  });

  it('publishes no API description, no counts and no single evaluation cases', async () => {
    for (const path of ['/docs', '/docs-json']) expect((await send(path)).status).toBe(404);
    expect(await (await send('/ready')).json()).toEqual({ status: 'ready' });
    const run = await db.evaluationRun.create({
      data: {
        id: randomUUID(),
        suite: 'agent',
        mode: 'agent:mock',
        category: 'deterministic',
        datasetVersion: 'test',
        caseCount: 1,
        metrics: { passRate: 1 },
        cases: [{ id: 'a', input: 'PRIVATE QUESTION' }],
        startedAt: new Date(),
        finishedAt: new Date(),
      },
    });
    try {
      const text = await (await send(`/evaluations/runs/${run.id}`)).text();
      expect(JSON.parse(text)).toMatchObject({ caseCount: 1, cases: [] });
      expect(text).not.toContain('PRIVATE');
    } finally {
      await db.evaluationRun.delete({ where: { id: run.id } });
    }
  });

  it('limits messages per session and address before a stream starts', async () => {
    // The limits count per calendar minute; this test must not cross the end of one.
    const elapsed = (Date.now() / 1000) % 60;
    if (elapsed > 35) await new Promise((resolve) => setTimeout(resolve, (60 - elapsed) * 1000));
    const cookie = await cookieOf();
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await chat(cookie)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    // A new cookie does not start over: the address has ten messages in a minute. Attempts
    // that were refused count, too.
    const second = await cookieOf();
    const more = [];
    for (let i = 0; i < 6; i++) more.push(await chat(second));
    expect(more.map((r) => r.status).filter((s) => s === 200).length).toBeLessThanOrEqual(5);
    expect(more.at(-1)!.status).toBe(429);
    expect(Number(more.at(-1)!.headers.get('retry-after'))).toBeGreaterThan(0);
    // A forged entry in front of the real address does not help.
    const third = await cookieOf();
    const forged = await chat(third, { 'x-forwarded-for': '9.9.9.9, 203.0.113.7' });
    expect(forged.status).toBe(429);
    const elsewhere = await cookieOf('198.51.100.9');
    expect((await chat(elsewhere, { 'x-forwarded-for': '198.51.100.9' })).status).toBe(200);
  }, 60_000);

  it('limits messages without trusting any address, as in render.yaml', async () => {
    const other = await startApi(
      {
        PUBLIC_MODE: 'true',
        WEB_ORIGIN: ORIGIN,
        SESSION_SECRET: 'public-tests-only-session-secret-0123456789',
        ALLOW_FAILURE_SIMULATION: 'false',
        TRUSTED_PROXY_HOPS: '0',
        CHAT_RATE_LIMIT_PER_MINUTE: '1',
      },
      4189,
    );
    try {
      const elapsed = (Date.now() / 1000) % 60;
      if (elapsed > 35) await new Promise((resolve) => setTimeout(resolve, (60 - elapsed) * 1000));
      const statuses = [];
      for (let i = 0; i < 13; i++) {
        // A new cookie and a forged address for every message.
        const headers = {
          'x-forwarded-host': HOST,
          'x-forwarded-for': `198.51.100.${i}`,
          'content-type': 'application/json',
          origin: ORIGIN,
        };
        const session = await fetch(`${other.base}/ai/status`, { headers });
        const reply = await fetch(`${other.base}/chat`, {
          method: 'POST',
          headers: { ...headers, cookie: session.headers.get('set-cookie')!.split(';')[0]! },
          body: JSON.stringify({ conversationId: randomUUID(), locale: 'en', text: 'Hello' }),
        });
        statuses.push(reply.status);
        await reply.text();
      }
      expect(statuses).toEqual([...Array<number>(12).fill(200), 429]);
    } finally {
      await other.stop();
    }
  }, 90_000);

  it('limits new sessions, but creates none for public data', async () => {
    const users = await db.demoUser.count();
    for (const path of ['/clinics', '/providers', '/store/products', '/evaluations/runs'])
      expect((await send(path)).headers.get('set-cookie')).toBeNull();
    expect(await db.demoUser.count()).toBe(users);
    const statuses = [];
    for (let i = 0; i < 31; i++) statuses.push((await send('/ai/status')).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(30);
    expect(statuses.at(-1)).toBe(429);
    expect(await db.demoUser.count()).toBe(users + 30);
  });

  it('refuses large bodies', async () => {
    const response = await chat(await cookieOf(), {}, 'x'.repeat(40_000));
    expect(response.status).toBe(413);
  });
});

describe('daily upkeep', () => {
  // Far in the future, so nothing here touches the days that other tests use.
  const now = new Date('2031-03-03T05:00:00Z');
  const cleanUp = async () => {
    const later = { gt: new Date('2031-01-01') };
    await db.appointmentSlot.deleteMany({
      where: { startsAt: later, appointments: { none: {} } },
    });
    // Otherwise the next run of the tests finds this day already done.
    await db.rateWindow.deleteMany({ where: { bucket: 'maintenance', startAt: later } });
  };
  beforeAll(cleanUp);
  afterAll(async () => {
    await cleanUp();
    // The jump to 2031 has removed the past and the present.
    await seedDatabase(db);
  });

  it('adds missing days, keeps bookings and removes what is older than 30 days', async () => {
    const [user, guest] = [randomUUID(), randomUUID()];
    await db.demoUser.createMany({
      data: [
        { id: user, lastSeenAt: now },
        { id: guest, lastSeenAt: new Date(now.getTime() - 31 * DAY) },
      ],
    });
    const conversation = (updatedAt: Date) => ({
      id: randomUUID(),
      userId: user,
      domain: 'healthcare',
      title: 't',
      state: {},
      updatedAt,
    });
    const [fresh, old] = [
      conversation(new Date(now.getTime() - 29 * DAY)),
      conversation(new Date(now.getTime() - 31 * DAY)),
    ];
    await db.conversation.createMany({ data: [fresh, old] });

    // Two processes at once, then once more: one does the work.
    const db2 = createPrismaClient(process.env['TEST_DATABASE_URL']);
    const results = await Promise.all([maintainDemo(db, { now }), maintainDemo(db2, { now })]);
    await db2.$disconnect();
    const reports = results.filter((r) => r !== null);
    expect(reports).toHaveLength(1);
    expect(reports[0]!.slotsCreated).toBeGreaterThan(1500);
    expect(await maintainDemo(db, { now })).toBeNull();

    expect(
      await db.conversation.findMany({ where: { userId: user }, select: { id: true } }),
    ).toEqual([{ id: fresh.id }]);
    expect(await db.demoUser.count({ where: { id: { in: [user, guest] } } })).toBe(1);

    // A booked slot stays booked when the task runs again, and the next day only adds a day.
    const slot = await db.appointmentSlot.findFirstOrThrow({
      where: { status: 'AVAILABLE', startsAt: { gt: new Date(now.getTime() + 5 * DAY) } },
    });
    await db.appointmentSlot.update({ where: { id: slot.id }, data: { status: 'BOOKED' } });
    const again = await maintainDemo(db, { now, force: true });
    expect(again!.slotsCreated).toBe(0);
    const tomorrow = await maintainDemo(db, { now: new Date(now.getTime() + DAY) });
    expect(tomorrow!.slotsCreated).toBeLessThan(300);
    const after = await db.appointmentSlot.findUniqueOrThrow({ where: { id: slot.id } });
    expect(after.status).toBe('BOOKED');
    await db.conversation.deleteMany({ where: { userId: user } });
    await db.demoUser.delete({ where: { id: user } });
  });

  it('readiness names what is missing', async () => {
    expect(await missingData(db, now)).toEqual([]);
    expect(await missingData(db, new Date('2032-01-01'))).toEqual(['upcoming slots']);
  });
});
