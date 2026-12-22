import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingestKnowledgeBase } from '@careguide/ai';
import { createPrismaClient, type Database } from '@careguide/database';
import { Browser, newConversation, startApi } from './harness.js';

const KB_ROOT = fileURLToPath(new URL('../../../data/knowledge-base', import.meta.url));

let db: Database;
let api: { stop(): Promise<void> };

beforeAll(async () => {
  db = createPrismaClient(process.env['TEST_DATABASE_URL']);
  await ingestKnowledgeBase(db, { root: KB_ROOT, embeddings: null, chunkSize: 700, overlap: 100 });
  api = await startApi();
}, 60_000);
afterAll(async () => {
  await api?.stop();
  await db.$disconnect();
});

interface Summary {
  id: string;
}
interface Citation {
  index: number;
  documentId: string;
  sourcePath: string;
}

describe('assistant domains over HTTP', () => {
  it('lists each conversation in its own domain only', async () => {
    const browser = new Browser();
    const clinic = newConversation();
    const store = newConversation();
    await browser.chat(clinic, { domain: 'healthcare', text: 'Is there parking at Moc Lan?' });
    await browser.chat(store, { domain: 'store', text: 'How much is shipping?' });

    const ids = async (query: string) =>
      (await browser.json<Summary[]>(`/conversations${query}`)).body.map((c) => c.id);
    expect(await ids('?domain=healthcare')).toEqual([clinic]);
    expect(await ids('?domain=store')).toEqual([store]);
    // Clients from before the store existed keep seeing healthcare only.
    expect(await ids('')).toEqual([clinic]);
    expect((await browser.json('/conversations?domain=billing')).status).toBe(400);
  });

  it('keeps the stored domain when a client sends another one', async () => {
    const browser = new Browser();
    const id = newConversation();
    await browser.chat(id, { domain: 'store', text: 'How much is shipping?' });
    const reply = await browser.chat(id, { domain: 'healthcare', text: 'Find a dermatologist' });
    expect(reply.error).toBe('DOMAIN_MISMATCH');
    expect(reply.parts.some((p) => p.type === 'data-providers')).toBe(false);

    const stored = await browser.json<{ domain: string; messages: unknown[] }>(
      `/conversations/${id}`,
    );
    expect(stored.body.domain).toBe('store');
    // The rejected message left no trace: one question and one answer.
    expect(stored.body.messages).toHaveLength(2);

    // Without a domain the stored one applies, not the default.
    const followUp = await browser.chat(id, { text: 'How long is the warranty on headphones?' });
    expect(followUp.error).toBeNull();
    expect(followUp.card<Citation[]>('citations')?.[0]?.sourcePath).toMatch(/^store\//);
  });

  it('rejects buttons of the other domain, even when replayed by hand', async () => {
    const browser = new Browser();
    const store = newConversation();
    const provider = await db.provider.findFirstOrThrow();
    const clinicAction = { type: 'show_slots', providerId: provider.id } as const;
    expect((await browser.chat(store, { domain: 'store', action: clinicAction })).error).toBe(
      'ACTION_NOT_ALLOWED',
    );
    const storeAction = { type: 'track_order', reference: 'OD-ABCDEFGH' } as const;
    expect(
      (await browser.chat(newConversation(), { domain: 'healthcare', action: storeAction })).error,
    ).toBe('ACTION_NOT_ALLOWED');
  });

  it('cites only documents of its own domain, for words that both corpora use', async () => {
    const browser = new Browser();
    for (const text of ['What payment methods are accepted?', 'Có thể thanh toán bằng thẻ không?'])
      for (const domain of ['healthcare', 'store'] as const) {
        const reply = await browser.chat(newConversation(), { domain, text });
        const paths = (reply.card<Citation[]>('citations') ?? []).map((c) => c.sourcePath);
        expect(
          paths.filter((path) => path.startsWith('store/') !== (domain === 'store')),
          `${domain}: ${text}`,
        ).toEqual([]);
      }
  });

  it('does not open a document through the other domain', async () => {
    const browser = new Browser();
    const documents = async (domain: string) =>
      (await browser.json<Summary[]>(`/knowledge/documents?domain=${domain}`)).body;
    const [clinicDocs, storeDocs] = [await documents('healthcare'), await documents('store')];
    expect(storeDocs).toHaveLength(8);
    const shared = clinicDocs.filter((d) => storeDocs.some((s) => s.id === d.id));
    expect(shared).toEqual([]);

    const open = async (id: string, domain: string) =>
      (await browser.request(`/knowledge/documents/${id}?domain=${domain}`)).status;
    expect(await open(storeDocs[0]!.id, 'store')).toBe(200);
    expect(await open(storeDocs[0]!.id, 'healthcare')).toBe(404);
    expect(await open(clinicDocs[0]!.id, 'store')).toBe(404);
  });

  it('never shows one browser the conversation of another', async () => {
    const [alice, bob] = [new Browser(), new Browser()];
    const id = newConversation();
    await alice.chat(id, { domain: 'store', text: 'How much is shipping?' });
    await bob.json('/conversations?domain=store');
    expect((await bob.json(`/conversations/${id}`)).status).toBe(404);
    expect((await bob.chat(id, { domain: 'store', text: 'And returns?' })).error).toBe('NOT_FOUND');
  });
});
