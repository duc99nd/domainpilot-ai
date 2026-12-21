import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, type Database } from '@careguide/database';
import { BookingService, DirectoryService, ProviderSearchService } from '@careguide/domain';
import {
  ChatService,
  KnowledgeRetriever,
  MockProvider,
  ingestKnowledgeBase,
  type AgentEvent,
} from '../src/index.js';

const KB_ROOT = fileURLToPath(new URL('../../../data/knowledge-base', import.meta.url));

let db: Database;
let chat: ChatService;
let booking: BookingService;

async function newUser(): Promise<string> {
  const id = randomUUID();
  await db.demoUser.create({ data: { id } });
  return id;
}

async function turn(
  userId: string,
  conversationId: string,
  body: { text?: string; action?: unknown },
  simulateOutage = false,
) {
  const events: AgentEvent[] = [];
  const request = { conversationId, locale: 'vi' as const, ...body } as Parameters<
    ChatService['runTurn']
  >[1];
  const result = await chat.runTurn(userId, request, (e) => events.push(e), { simulateOutage });
  return { ...result, events };
}

beforeAll(async () => {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url || !url.includes('_test')) throw new Error('Integration tests need TEST_DATABASE_URL');
  db = createPrismaClient(url);
  await ingestKnowledgeBase(db, { root: KB_ROOT, embeddings: null, chunkSize: 700, overlap: 100 });
  booking = new BookingService(db);
  const retriever = new KnowledgeRetriever(db, null, { topK: 5, minVectorSimilarity: 0 });
  chat = new ChatService(
    db,
    {
      search: new ProviderSearchService(db),
      directory: new DirectoryService(db),
      booking,
      retriever,
    },
    new MockProvider(),
    { maxToolCalls: 6, maxInputChars: 2000, llmTimeoutMs: 5000, retrievalMode: 'lexical', topK: 5 },
  );
}, 60_000);
afterAll(async () => db.$disconnect());

describe('chat service (mock provider)', () => {
  it('keeps conversations isolated between demo sessions', async () => {
    const alice = await newUser();
    const bob = await newUser();
    const conversationId = randomUUID();
    await turn(alice, conversationId, { text: 'Tìm bác sĩ da liễu ở Cầu Giấy' });

    await expect(chat.getConversation(bob, conversationId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(turn(bob, conversationId, { text: 'Xin chào' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(chat.deleteConversation(bob, conversationId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(await chat.listConversations(bob)).toHaveLength(0);
    expect((await chat.getConversation(alice, conversationId)).messages).toHaveLength(2);
  });

  it('never books during a chat turn and never persists the confirmation token', async () => {
    const user = await newUser();
    const conversationId = randomUUID();
    const search = await turn(user, conversationId, { text: 'Tìm bác sĩ da liễu ở Cầu Giấy' });
    const providers = search.events.find((e) => e.type === 'card' && e.card.type === 'providers');
    const slotId = JSON.stringify(providers).match(/slot_[a-z0-9_-]+/)?.[0];
    expect(slotId).toBeDefined();

    const prepared = await turn(user, conversationId, { action: { type: 'select_slot', slotId } });
    const confirmation = prepared.events.find(
      (e) => e.type === 'card' && e.card.type === 'confirmation',
    );
    const token = (confirmation as { card: { data: { token: string } } }).card.data.token;
    expect(token.length).toBeGreaterThan(20);

    // Still available: only the explicit confirm endpoint books.
    expect((await db.appointmentSlot.findUniqueOrThrow({ where: { id: slotId! } })).status).toBe(
      'AVAILABLE',
    );
    const stored = JSON.stringify(await chat.getConversation(user, conversationId));
    expect(stored).not.toContain(token);

    const result = await booking.confirm(user, token, 'Nguyễn Văn Demo');
    expect(result.appointment.status).toBe('CONFIRMED');
    await booking.confirm(
      user,
      (await booking.prepareCancellation(user, result.appointment.id)).token,
    );
  });

  it('answers knowledge questions with citations and refuses medical advice', async () => {
    const user = await newUser();
    const kb = await turn(user, randomUUID(), { text: 'Cần mang giấy tờ gì khi đi khám?' });
    expect(kb.meta.intent).toBe('knowledge_question');
    expect(kb.events.some((e) => e.type === 'citations' && e.citations.length > 0)).toBe(true);

    const advice = await turn(user, randomUUID(), {
      text: 'Tôi bị nổi mẩn đỏ thì nên uống thuốc gì?',
    });
    expect(advice.meta.toolCalls).toHaveLength(0);
    expect(advice.events.some((e) => e.type === 'card' && e.card.type === 'providers')).toBe(false);
  });

  it('falls back to rules and labels the turn as degraded during a simulated outage', async () => {
    const user = await newUser();
    const result = await turn(user, randomUUID(), { text: 'Tìm bác sĩ nhi' }, true);
    expect(result.meta.degraded).toBe(true);
    expect(result.events.some((e) => e.type === 'notice' && e.kind === 'degraded')).toBe(true);
    expect(result.meta.toolCalls).toContain('searchProviders');
  });
});
