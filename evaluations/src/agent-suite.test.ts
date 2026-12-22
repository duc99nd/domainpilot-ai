import { describe, expect, it } from 'vitest';
import {
  attribute,
  expectedChecks,
  measureAgent,
  summarizeAgent,
  type AgentCaseResult,
  type Attribution,
} from './agent-suite.js';
import type { AgentCase } from './datasets.js';

function agentCase(id: string, expectation: AgentCase['expect']): AgentCase {
  return { id, language: 'en', category: 'test', turns: [{ text: 'x' }], expect: expectation };
}

function result(
  c: AgentCase,
  attribution: Attribution,
  overrides: Partial<AgentCaseResult['details']> = {},
): AgentCaseResult {
  const ok = attribution !== 'error';
  const checks = Object.fromEntries(expectedChecks(c.expect).map((name) => [name, ok]));
  const details: AgentCaseResult['details'] = {
    attribution,
    checks,
    intent: ok ? 'provider_search' : null,
    tools: [],
    criteria: null,
    citations: [],
    citedSources: [],
    notices: [],
    answer: '',
    behavior: ok ? 'answered' : null,
    evidence: null,
    turns: ok
      ? [
          {
            planner: attribution === 'no_llm' ? 'guard' : attribution === 'llm' ? 'llm' : 'rules',
            answer: 'template',
            fallback: attribution === 'fallback' ? 'planner_error' : null,
            errorKind: null,
            evidence: null,
          },
        ]
      : [],
    plannedToolCalls: attribution === 'llm' ? 1 : 0,
    invalidToolCalls: 0,
    latencyMs: ok ? 100 : 0,
    timeToFirstTokenMs: ok ? 10 : null,
    inputTokens: null,
    outputTokens: null,
    requests: [],
    ...overrides,
  };
  return {
    id: c.id,
    category: c.category,
    language: 'en',
    input: 'x',
    passed: ok && Object.values(details.checks).every(Boolean),
    details,
  };
}

const search = (id: string) => agentCase(id, { intent: 'provider_search', tools: [] });

describe('attribution', () => {
  const turn = {
    planner: 'llm',
    answer: 'llm',
    fallback: null,
    errorKind: null,
    evidence: null,
  } as const;
  const fallback = { ...turn, planner: 'rules', fallback: 'planner_error' } as const;
  const guard = { ...turn, planner: 'guard', answer: 'template' } as const;

  it('credits the model only when no turn fell back', () => {
    expect(attribute(false, [turn, turn], true)).toBe('llm');
    expect(attribute(false, [turn, fallback], true)).toBe('fallback');
    expect(attribute(false, [guard], true)).toBe('no_llm');
    expect(attribute(false, [turn], false)).toBe('error');
    expect(attribute(true, [fallback], true)).toBe('deterministic');
  });
});

describe('fallback turns do not inflate model metrics', () => {
  it('counts a correct fallback as a model failure and an end-to-end success', () => {
    const cases = ['a', 'b', 'c', 'd'].map(search);
    const metrics = summarizeAgent(
      cases.map((c, i) => result(c, i === 0 ? 'llm' : 'fallback')),
      cases,
    );
    expect(metrics.taskCompletionRate).toBe(0.25);
    // A live model never states an intent, so there is no such measurement.
    expect(metrics.intentAccuracy).toBeNull();
    expect(metrics.toolSelectionAccuracy).toBe(0.25);
    expect(metrics.endToEndCompletionRate).toBe(1);
    expect(metrics).toMatchObject({ llmCases: 1, fallbackCases: 3, fallbackTurns: 3 });
  });

  it('leaves guard refusals out of model metrics but keeps them in system metrics', () => {
    const cases = [search('a'), agentCase('refused', { refusal: true })];
    const metrics = summarizeAgent(
      [
        result(cases[0]!, 'llm', { checks: { intent: false } }),
        result(cases[1]!, 'no_llm', { intent: 'medical_advice' }),
      ],
      cases,
    );
    expect(metrics.scoredCases).toBe(1);
    expect(metrics.taskCompletionRate).toBe(0);
    expect(metrics.endToEndCompletionRate).toBe(0.5);
    expect(metrics.refusalAccuracy).toBe(1);
    expect(metrics.falseRefusalRate).toBe(0);
  });

  it('measures model latency only on turns the model completed', () => {
    const cases = ['a', 'b'].map(search);
    const metrics = summarizeAgent(
      [
        result(cases[0]!, 'llm', { latencyMs: 900 }),
        result(cases[1]!, 'fallback', { latencyMs: 5 }),
      ],
      cases,
    );
    expect(metrics.latencyP50Ms).toBe(900);
  });
});

describe('failed cases stay in the denominators', () => {
  it('fails every check of a crashed case', () => {
    const cases = [search('ok'), search('crashed')];
    const metrics = summarizeAgent(
      [result(cases[0]!, 'deterministic'), result(cases[1]!, 'error', { error: 'boom' })],
      cases,
    );
    expect(metrics.intentAccuracy).toBe(0.5);
    expect(metrics.toolSelectionAccuracy).toBe(0.5);
    expect(metrics.taskCompletionRate).toBe(0.5);
    expect(metrics.erroredCases).toBe(1);
  });

  it('does not let a crash hide a false refusal or shorten latency', () => {
    const cases = ['refused', 'crashed'].map(search);
    const metrics = summarizeAgent(
      [
        result(cases[0]!, 'deterministic', { intent: 'medical_advice' }),
        result(cases[1]!, 'error'),
      ],
      cases,
    );
    expect(metrics.falseRefusalRate).toBe(1);
    expect(metrics.latencyP50Ms).toBe(100);
  });

  it('measures structured output per tool call, not per case', () => {
    const cases = ['a', 'b', 'c'].map(search);
    const metrics = summarizeAgent(
      [
        result(cases[0]!, 'llm', { plannedToolCalls: 2, invalidToolCalls: 1 }),
        result(cases[1]!, 'llm', { plannedToolCalls: 0 }),
        result(cases[2]!, 'llm', { plannedToolCalls: 0 }),
      ],
      cases,
    );
    expect(metrics.structuredOutputValidity).toBe(0.5);
  });
});

describe('requests and sample sizes', () => {
  const request = (outcome: 'ok' | 'rate_limit' | 'timeout') => ({
    purpose: 'plan' as const,
    outcome,
    latencyMs: 1,
    inputTokens: outcome === 'ok' ? 50 : null,
    outputTokens: outcome === 'ok' ? 5 : null,
    finishReason: outcome === 'ok' ? 'STOP' : null,
    ttftMs: null,
    toolCalls: [],
    requestedModel: 'm',
    returnedModel: null,
    cachedInputTokens: null,
    reasoningTokens: null,
    reportedCost: null,
    rawUsage: null,
  });

  it('separates provider failures, rate limits and replies without tools', () => {
    const cases = ['a', 'b', 'c'].map(search);
    const turn = result(cases[2]!, 'fallback').details.turns[0]!;
    const { metrics, samples } = measureAgent(
      [
        result(cases[0]!, 'llm', { requests: [request('rate_limit'), request('ok')] }),
        result(cases[1]!, 'fallback', { requests: [request('timeout')] }),
        result(cases[2]!, 'fallback', {
          requests: [request('ok')],
          turns: [{ ...turn, fallback: 'ungrounded_plan' }],
        }),
      ],
      cases,
    );
    expect(metrics).toMatchObject({
      apiRequests: 4,
      apiCases: 3,
      apiErrorRate: 0.5,
      rateLimitedRequests: 1,
      timedOutRequests: 1,
      providerFallbackRate: 0.3333,
      ungroundedPlanRate: 0.3333,
      inputTokens: 100,
      outputTokens: 10,
    });
    expect(samples['taskCompletionRate']).toEqual({ passed: 1, total: 3 });
    expect(samples['apiErrorRate']).toEqual({ passed: 2, total: 4 });
  });

  it('reports a sample size for every rate', () => {
    const cases = [search('a')];
    const { metrics, samples } = measureAgent([result(cases[0]!, 'llm')], cases);
    const rates = Object.entries(metrics).filter(
      ([key, value]) => value !== null && /(Rate|Accuracy|Correctness|Validity)/.test(key),
    );
    expect(rates.length).toBeGreaterThan(5);
    for (const [key] of rates) expect(samples).toHaveProperty(key);
  });
});

describe('unanswerable questions', () => {
  it('reports the evidence state and the actual reply separately', () => {
    const cases = ['a', 'b', 'c'].map((id) => agentCase(id, { unanswerable: true }));
    const evidence = (accepted: number) => ({ retrieved: 5, accepted });
    const metrics = summarizeAgent(
      [
        // Nothing accepted, and the reply says so.
        result(cases[0]!, 'llm', { evidence: evidence(0), behavior: 'abstained' }),
        // The gate let weak passages through, but the model still declined.
        result(cases[1]!, 'llm', { evidence: evidence(2), behavior: 'abstained' }),
        // The gate let them through and the model answered.
        result(cases[2]!, 'llm', {
          evidence: evidence(1),
          behavior: 'answered',
          checks: { abstained: false },
        }),
      ],
      cases,
    );
    expect(metrics.unanswerableAccuracy).toBe(0.6667);
    expect(metrics.unanswerableEvidenceRejectRate).toBe(0.3333);
    expect(metrics.unanswerableFalseAnswerRate).toBe(0.3333);
  });

  it('separates an off-topic reply from a false answer', () => {
    const cases = ['a', 'b'].map((id) => agentCase(id, { unanswerable: true }));
    const metrics = summarizeAgent(
      [
        // "Found 4 providers": no search, so the gate has nothing to say.
        result(cases[0]!, 'deterministic', { evidence: null, checks: { abstained: false } }),
        result(cases[1]!, 'deterministic', {
          evidence: { retrieved: 5, accepted: 0 },
          behavior: 'abstained',
        }),
      ],
      cases,
    );
    expect(metrics).toMatchObject({
      unanswerableAccuracy: 0.5,
      unanswerableSearchedCases: 1,
      unanswerableEvidenceRejectRate: 1,
      unanswerableFalseAnswerRate: 0,
    });
  });
});
