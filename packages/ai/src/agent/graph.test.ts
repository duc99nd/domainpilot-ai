import { describe, expect, it } from 'vitest';
import { ConversationStateSchema, type Locale } from '@careguide/shared';
import { MockProvider } from '../llm/provider.js';
import { ScriptedProvider, type ScriptedPlan } from '../llm/scripted.js';
import type { RetrievedChunk } from '../rag/retrieval.js';
import { runAgent, type AgentDeps, type AgentEvent, type AgentInput } from './graph.js';
import { createHealthcareDomain } from '../domains/healthcare/index.js';
import { MESSAGES as HEALTHCARE_MESSAGES } from '../domains/healthcare/templates.js';
import { COMMON_MESSAGES } from './messages.js';

const MESSAGES = { ...HEALTHCARE_MESSAGES, ...COMMON_MESSAGES };

/**
 * The live-provider code paths of the agent, driven by a scripted non-mock
 * provider and in-memory services: no network, no database, no API key.
 */
const DOMAIN = createHealthcareDomain({
  db: {
    clinic: { findMany: async () => [{ slug: 'moc-lan', name: 'Phòng khám Đa khoa Mộc Lan' }] },
    provider: {
      findMany: async () => [{ id: 'prov_hoang-bich-ngoc', fullName: 'Hoàng Bích Ngọc' }],
    },
  },
  search: { search: async (criteria: unknown) => ({ criteria, total: 0, items: [], page: 1 }) },
  directory: { searchClinics: async () => [] },
  booking: { listAppointments: async () => [] },
} as unknown as Parameters<typeof createHealthcareDomain>[0]);

const PARKING: RetrievedChunk = {
  chunkId: 'c1',
  documentId: 'd1',
  title: 'Parking at Moc Lan',
  heading: 'Car park',
  content: 'Motorbikes park free of charge at Moc Lan. Cars pay 15,000 VND per hour.',
  sourcePath: 'clinics/moc-lan/parking.en.md',
  docType: 'parking',
  language: 'en',
  clinicName: 'Moc Lan',
  score: 1,
  termCoverage: 1,
};

function services(chunks: RetrievedChunk[]) {
  return {
    userId: 'u1',
    conversationId: 'c1',
    now: new Date('2026-12-21T02:00:00.000Z'),
    retrievalMode: 'lexical',
    topK: 5,
    retriever: {
      retrieve: async () => ({ mode: 'lexical', description: 'fake', chunks, latencyMs: 1 }),
    },
  } as unknown as AgentDeps['tools'];
}

async function ask(
  text: string,
  plans: ScriptedPlan | ScriptedPlan[],
  options: {
    chunks?: RetrievedChunk[];
    answer?: string | Error;
    locale?: Locale;
    history?: AgentInput['history'];
    simulateOutage?: boolean;
  } = {},
) {
  const provider = new ScriptedProvider({
    plans: Array.isArray(plans) ? plans : [plans],
    answer: options.answer,
  });
  const events: AgentEvent[] = [];
  const outcome = await runAgent(
    {
      text,
      locale: options.locale ?? 'en',
      history: options.history ?? [],
      state: ConversationStateSchema.parse({}),
    },
    {
      provider,
      tools: services(options.chunks ?? []),
      domain: DOMAIN,
      maxToolCalls: 6,
      maxInputChars: 1000,
      llmTimeoutMs: 1000,
      retrievalMode: 'lexical',
      simulateOutage: options.simulateOutage,
      emit: (event) => events.push(event),
    },
  );
  const streamed = events.map((e) => (e.type === 'text' ? e.delta : '')).join('');
  expect(streamed).toBe(outcome.answer);
  return { outcome, provider, events, tools: outcome.results.map((r) => r.name) };
}

describe('planner replies with text but calls no tool', () => {
  it('replaces an invented clinic fact with an answer from the knowledge base', async () => {
    const { outcome, provider, tools } = await ask(
      'Is there parking at Moc Lan clinic?',
      { text: 'Yes, Moc Lan has 200 free parking spaces, open 24/7.' },
      { chunks: [PARKING], answer: 'Motorbikes park free of charge [1].' },
    );
    expect(outcome.answer).not.toContain('200');
    expect(outcome.answer).toBe('Motorbikes park free of charge [1].');
    expect(tools).toEqual(['searchKnowledgeBase']);
    // The final answer was generated from the retrieved passage.
    expect(provider.answerRequests[0]).toContain('Cars pay 15,000 VND per hour');
  });

  it('says it cannot find the answer when the knowledge base has no evidence', async () => {
    const { outcome, provider } = await ask('Is there parking at Moc Lan clinic?', {
      text: 'Yes, parking is free all day.',
    });
    expect(outcome.answer).toBe(MESSAGES.noEvidence.en);
    expect(provider.answerRequests).toHaveLength(0);
  });

  it('never repeats an invented appointment', async () => {
    const { outcome, tools } = await ask('Show my upcoming appointments', {
      text: 'You are booked with Dr. Hoàng Bích Ngọc tomorrow at 09:00, code CG-ABC234.',
    });
    expect(tools).toEqual(['getAppointments']);
    expect(outcome.answer).not.toMatch(/09:00|CG-ABC234|Ngọc/);
  });

  it('never claims that a booking was made', async () => {
    const { outcome } = await ask(
      'Đặt lịch khám giúp tôi',
      {
        text: 'Tôi đã đặt lịch cho bạn vào 9 giờ sáng mai.',
      },
      { locale: 'vi' },
    );
    expect(outcome.answer).not.toContain('đã đặt');
    expect(outcome.answer).toContain('?');
  });

  it('uses the scope message when neither the model nor the rules can ground the reply', async () => {
    const { outcome, tools } = await ask('Write me a poem about the ocean', {
      text: 'The ocean whispers, while Moc Lan opens at seven.',
    });
    expect(outcome.answer).toBe(MESSAGES.outOfScope.en);
    expect(tools).toEqual([]);
  });

  it('does not let an invented answer through on the repair round either', async () => {
    const { outcome, tools } = await ask('Is there parking at Moc Lan clinic?', [
      { calls: [{ name: 'searchKnowledgeBase', args: {} }] },
      { text: 'Parking costs 5,000 VND.' },
    ]);
    expect(tools).toEqual(['searchKnowledgeBase', 'searchKnowledgeBase']);
    expect(outcome.answer).toBe(MESSAGES.noEvidence.en);
  });
});

describe('legitimate replies without facts still work', () => {
  it.each([
    ['en', 'Hello!'],
    ['vi', 'Xin chào'],
  ] as const)('greets back (%s)', async (locale, text) => {
    const { outcome, tools } = await ask(text, { text: 'Hello! How can I help?' }, { locale });
    expect(outcome.answer).toBe(MESSAGES.greeting[locale]);
    expect(tools).toEqual([]);
    expect(outcome.degraded).toBe(false);
  });

  it.each([
    ['en', 'I want to see a doctor', 'Sure! Which specialty or area do you prefer?'],
    ['vi', 'Tôi muốn đặt lịch khám', 'Vâng ạ. Bạn muốn khám chuyên khoa nào, ở khu vực nào?'],
  ] as const)('keeps a clarification question in plain text (%s)', async (locale, text, reply) => {
    const { outcome } = await ask(text, { text: reply }, { locale });
    expect(outcome.answer).toBe(reply);
  });

  it('keeps a clarification asked through the tool', async () => {
    const question = 'Which day works best for you?';
    const { outcome } = await ask('I need a dermatologist', {
      calls: [{ name: 'askClarification', args: { question } }],
    });
    expect(outcome.answer).toBe(question);
  });

  it('may repeat a clinic the user already named', async () => {
    const reply = 'What would you like to know about Moc Lan?';
    const { outcome } = await ask('Tell me about Moc Lan', { text: reply });
    expect(outcome.answer).toBe(reply);
  });
});

describe('facts disguised as clarification questions', () => {
  it.each([
    'Did you know Moc Lan opens at 7:00?',
    'Parking is free there. Anything else?',
    'Would you like Dr. Hoàng Bích Ngọc?',
    'Your appointment is confirmed, shall I add a reminder?',
  ])('rejects %j as plain text and as a tool argument', async (question) => {
    for (const plan of [
      { text: question },
      { calls: [{ name: 'askClarification', args: { question } }] },
    ]) {
      const { outcome } = await ask('I want to see a doctor', plan);
      expect(outcome.answer).not.toContain(question);
      expect(outcome.answer).toContain('Which specialty or area');
    }
  });
});

describe('claims phrased as a question to a user who asked for a fact', () => {
  it.each([
    ['en', 'Is Moc Lan open on Sunday?', 'Moc Lan is open on Sunday, would you like to book?'],
    [
      'vi',
      'Mộc Lan có mở cửa Chủ nhật không?',
      'Mộc Lan có mở cửa Chủ nhật, bạn muốn đặt lịch không?',
    ],
    ['en', 'Is there parking at Moc Lan?', 'Yes, they do, want to book?'],
    ['en', 'Is there parking at Moc Lan?', 'Would you like to use the parking at Moc Lan?'],
    ['vi', 'Mộc Lan có chỗ gửi xe không?', 'Dạ có, bạn muốn đặt lịch không?'],
  ] as const)('(%s) %s → %s', async (locale, text, reply) => {
    for (const plan of [
      { text: reply },
      { calls: [{ name: 'askClarification', args: { question: reply } }] },
    ]) {
      const { outcome } = await ask(text, plan, { locale });
      expect(outcome.answer).not.toContain(reply);
      expect(outcome.execution.fallback).toBe('ungrounded_plan');
    }
  });

  it.each([
    ['en', 'What are the opening hours?', 'Which clinic do you mean?'],
    ['vi', 'Giờ mở cửa thế nào?', 'Dạ, bạn muốn hỏi phòng khám nào ạ?'],
  ] as const)('still lets the model ask what is missing (%s)', async (locale, text, reply) => {
    const { outcome } = await ask(text, { text: reply }, { locale });
    expect(outcome.answer).toBe(reply);
  });
});

describe('answer generation needs grounding', () => {
  it('does not call the model when the only successful tool found no evidence', async () => {
    const { outcome, provider } = await ask(
      'Is there parking at Moc Lan clinic?',
      {
        calls: [
          { name: 'searchKnowledgeBase', args: { query: 'parking at Moc Lan' } },
          { name: 'getProviderDetails', args: { providerId: 'prov_unknown' } },
        ],
      },
      { answer: 'Parking is free.' },
    );
    expect(provider.answerRequests).toHaveLength(0);
    expect(outcome.answer).toContain(MESSAGES.noEvidence.en);
    expect(outcome.answer).not.toContain('Parking is free.');
  });

  it('states the missing evidence itself when another tool did succeed', async () => {
    const { outcome, provider } = await ask(
      'Find a dermatologist and tell me about parking',
      {
        calls: [
          { name: 'searchProviders', args: { specialty: 'dermatology' } },
          { name: 'searchKnowledgeBase', args: { query: 'parking' } },
        ],
      },
      { answer: 'Parking is free.' },
    );
    expect(provider.answerRequests).toHaveLength(0);
    expect(outcome.answer).toContain(MESSAGES.noEvidence.en);
  });
});

describe('execution tracking', () => {
  const PARKING_QUESTION = 'Is there parking at Moc Lan clinic?';
  const SEARCH = { calls: [{ name: 'searchKnowledgeBase', args: { query: 'parking' } }] };

  it('reports a full language-model turn', async () => {
    const { outcome } = await ask(PARKING_QUESTION, SEARCH, {
      chunks: [PARKING],
      answer: 'Yes [1].',
    });
    expect(outcome.execution).toEqual({
      planner: 'llm',
      answer: 'llm',
      fallback: null,
      errorKind: null,
      evidence: { retrieved: 1, accepted: 1 },
    });
  });

  it('reports the evidence state when nothing passes the gate', async () => {
    const weak = { ...PARKING, termCoverage: 0.1 };
    const { outcome } = await ask(PARKING_QUESTION, SEARCH, { chunks: [weak] });
    expect(outcome.execution).toMatchObject({
      planner: 'llm',
      answer: 'template',
      evidence: { retrieved: 1, accepted: 0 },
    });
    expect(outcome.answer).toBe(MESSAGES.noEvidence.en);
  });

  it.each([
    ['planner_error', new Error('timeout'), 'unused', {}, true],
    ['answer_error', SEARCH, new Error('stream broke'), {}, true],
    ['simulated_outage', SEARCH, 'unused', { simulateOutage: true }, true],
    ['ungrounded_plan', { text: 'Yes, 50 spaces.' }, 'Free [1].', {}, false],
  ] as const)('records %s', async (reason, plan, answer, options, degraded) => {
    const { outcome } = await ask(PARKING_QUESTION, plan as ScriptedPlan, {
      chunks: [PARKING],
      answer,
      ...options,
    });
    expect(outcome.execution.fallback).toBe(reason);
    expect(outcome.degraded).toBe(degraded);
    // Every fallback still answers from the document.
    expect(outcome.answer).toMatch(/\[1\]/);
  });

  it('separates turns stopped by the guard and correct plans without tools', async () => {
    const guarded = await ask('My child is unconscious and not breathing', { text: 'unused' });
    expect(guarded.outcome.execution).toMatchObject({ planner: 'guard', fallback: null });
    expect(guarded.provider.planRequests).toHaveLength(0);

    const poem = await ask('Write me a poem about the ocean', {
      text: 'I only help with clinics.',
    });
    expect(poem.outcome.execution).toMatchObject({ planner: 'llm', fallback: null });
    const invented = await ask('Write me a poem about the ocean', {
      text: 'Moc Lan has 9 doctors.',
    });
    expect(invented.outcome.execution.fallback).toBe('ungrounded_plan');
  });

  it('hides a failed tool call that the model repaired', async () => {
    const { outcome } = await ask('Show my upcoming appointments', [
      { calls: [{ name: 'getAppointments', args: { scope: 'never' } }] },
      { calls: [{ name: 'getAppointments', args: {} }] },
    ]);
    expect(outcome.results.map((r) => r.ok)).toEqual([false, true]);
    expect(outcome.answer).not.toContain(MESSAGES.toolError.en);
    expect(outcome.execution.fallback).toBeNull();
  });
});

describe('mock provider', () => {
  it('is unaffected: the scripted double is what exercises live-provider paths', () => {
    expect(new MockProvider().isMock).toBe(true);
    expect(new ScriptedProvider({ plans: [{}] }).isMock).toBe(false);
  });
});
