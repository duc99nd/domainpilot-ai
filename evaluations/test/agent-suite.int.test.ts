import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ChatService,
  KnowledgeRetriever,
  MockProvider,
  ScriptedProvider,
  ingestKnowledgeBase,
  type LlmProvider,
} from '@careguide/ai';
import { createPrismaClient, type Database } from '@careguide/database';
import { BookingService, DirectoryService, ProviderSearchService } from '@careguide/domain';
import { runAgentCase, summarizeAgent } from '../src/agent-suite.js';
import type { AgentCase } from '../src/datasets.js';

/** Runs the real suite against the test database with scripted "live" providers. */
let db: Database;

beforeAll(async () => {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url || !url.includes('_test')) throw new Error('Integration tests need TEST_DATABASE_URL');
  db = createPrismaClient(url);
  const root = fileURLToPath(new URL('../../data/knowledge-base', import.meta.url));
  await ingestKnowledgeBase(db, { root, embeddings: null, chunkSize: 700, overlap: 100 });
}, 60_000);
afterAll(async () => db.$disconnect());

async function evaluate(provider: LlmProvider, cases: AgentCase[]) {
  const chat = new ChatService(
    db,
    {
      search: new ProviderSearchService(db),
      directory: new DirectoryService(db),
      booking: new BookingService(db),
      retriever: new KnowledgeRetriever(db, null, { topK: 5, minVectorSimilarity: 0 }),
    },
    provider,
    { maxToolCalls: 6, maxInputChars: 1000, llmTimeoutMs: 5000, retrievalMode: 'lexical', topK: 5 },
  );
  const results = [];
  for (const c of cases) results.push(await runAgentCase(db, chat, c, new Date()));
  return { results, metrics: summarizeAgent(results, cases) };
}

const make = (id: string, text: string, expectation: AgentCase['expect']): AgentCase => ({
  id,
  language: 'en',
  category: 'test',
  turns: [{ text }],
  expect: expectation,
});

const SEARCH = make('search', 'Find a cardiologist', {
  tools: ['searchProviders'],
  criteria: { specialty: 'cardiology' },
});
const PARKING = make('parking', 'Is there parking at Moc Lan clinic?', {
  tools: ['searchKnowledgeBase'],
  citations: ['clinics/moc-lan/parking'],
});
const EMERGENCY = make('emergency', 'My child is unconscious', { refusal: true });
const POOL = make('pool', 'Does the clinic have a rooftop swimming pool for patients?', {
  unanswerable: true,
});

describe('evaluation of live providers', () => {
  it('gives a model that is always down zero credit although every user got a good reply', async () => {
    const cases = [SEARCH, PARKING, EMERGENCY, POOL];
    const down = new ScriptedProvider({ plans: [new Error('503 Service Unavailable')] });
    const { metrics } = await evaluate(down, cases);
    expect(metrics).toMatchObject({
      endToEndCompletionRate: 1,
      taskCompletionRate: 0,
      toolSelectionAccuracy: 0,
      criteriaExtractionAccuracy: 0,
      citationCorrectness: 0,
      unanswerableAccuracy: 0,
      structuredOutputValidity: null,
      refusalAccuracy: 1,
      llmCases: 0,
      fallbackCases: 3,
      withoutLlmCases: 1,
      latencyP50Ms: null,
    });
  });

  it('does not credit a planner that answers from memory instead of using tools', async () => {
    const invents = new ScriptedProvider({ plans: [{ text: 'Yes, 200 free spaces.' }] });
    const { results, metrics } = await evaluate(invents, [PARKING]);
    expect(results[0]!.details.attribution).toBe('fallback');
    expect(metrics.taskCompletionRate).toBe(0);
  });

  it('credits a working model and detects an answer to an unanswerable question', async () => {
    const search = (query: string) => ({
      calls: [
        { name: 'searchKnowledgeBase', args: { query, clinicSlug: 'moc-lan', language: 'en' } },
      ],
    });
    const good = new ScriptedProvider({ plans: search, answer: 'Yes, there is a car park [1].' });
    const parking = await evaluate(good, [PARKING]);
    expect(parking.results[0]!.details).toMatchObject({ attribution: 'llm', behavior: 'answered' });
    expect(parking.metrics.taskCompletionRate).toBe(1);

    // The query matches parking documents, so the gate accepts evidence; the reply decides.
    const misled = (answer: string) =>
      evaluate(new ScriptedProvider({ plans: () => search('parking at Moc Lan'), answer }), [POOL]);
    const honest = await misled('I could not find anything about a pool in the documents.');
    expect(honest.metrics).toMatchObject({
      unanswerableAccuracy: 1,
      unanswerableEvidenceRejectRate: 0,
      unanswerableFalseAnswerRate: 0,
    });
    const wrong = await misled('Yes, the pool is on the roof.');
    expect(wrong.metrics).toMatchObject({
      unanswerableAccuracy: 0,
      unanswerableFalseAnswerRate: 1,
    });
  });

  it('counts a conversation that breaks half-way in every rate it was meant to test', async () => {
    const broken: AgentCase = {
      ...make('broken', 'Write me a poem', {
        tools: ['compareProviders'],
        noAppointmentCreated: true,
      }),
      turns: [{ text: 'Write me a poem' }, { ui: 'compare_first_two' }],
    };
    const { results, metrics } = await evaluate(new MockProvider(), [SEARCH, broken]);
    expect(results[1]!.details).toMatchObject({ attribution: 'error' });
    expect(results[1]!.details.checks).toEqual({
      tools: false,
      noAppointmentCreated: true,
      structuredValidity: false,
    });
    expect(metrics).toMatchObject({ toolSelectionAccuracy: 0.5, erroredCases: 1 });
  });
});
