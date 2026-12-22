import { randomUUID } from 'node:crypto';
import type { AgentEvent, ChatService } from '@careguide/ai';
import type { Database } from '@careguide/database';
import {
  addDays,
  toLocalDate,
  type ChatAction,
  type ChatRequest,
  type DomainId,
  type OrderList,
  type ProductList,
  type ResponseMeta,
  type TurnExecution,
} from '@careguide/shared';
import type { ApiRequest } from './quota.js';
import { citedIndexes, classifyAnswer, type AnswerBehavior } from './answer-behavior.js';
import type { AgentCase, Turn } from './datasets.js';
import { mean, percentile, round, sameTools, stem, subsetMatches } from './metrics.js';

interface CardEvent {
  type: string;
  data: Record<string, unknown>;
}

interface TurnRecord {
  meta: ResponseMeta;
  answer: string;
  cards: CardEvent[];
  citations: Array<{ index: number; sourcePath: string }>;
  notices: string[];
}

/** Everything a case produced, before any judgement. Contains no confirmation token. */
export interface AgentObservation {
  id: string;
  isMock: boolean;
  observedAt: string;
  turns: Array<
    Omit<TurnRecord, 'cards'> & {
      cards: string[];
      criteria: Record<string, unknown> | null;
      /** Store turns only: products of the last card that shows some. */
      products?: string[];
      /** Time spent waiting for the evaluation's own rate limit; not part of the latency. */
      waitedMs: number;
    }
  >;
  /** Error code of every tool call, in order; null for a successful call. */
  toolErrors: Array<string | null>;
  appointments: number;
  /** Absent in observations made before the store existed. */
  returns?: number;
  requests: ApiRequest[];
  error?: string;
}

/** How providers name a reply that ended by itself or with a tool call. */
const NORMAL_END = new Set(['STOP', 'stop', 'tool_calls', 'completed']);

/** Reports the API requests of the evaluated provider, if it is a live one. */
export interface Telemetry {
  take(): { requests: ApiRequest[]; waitedMs: number };
}

/**
 * Who produced the result of a case:
 *  - deterministic: mock provider, no language model involved
 *  - llm: a live model planned it and no turn fell back
 *  - fallback: a live model was configured, but the rules or a template replaced
 *    its output in at least one turn
 *  - no_llm: a live model was configured but never asked (guard refusals, clicks)
 *  - error: the conversation did not finish
 */
export type Attribution = 'deterministic' | 'llm' | 'fallback' | 'no_llm' | 'error';

export interface AgentCaseResult {
  id: string;
  category: string;
  language: 'vi' | 'en';
  input: string;
  /** What the user experienced, including any fallback. */
  passed: boolean;
  details: {
    attribution: Attribution;
    checks: Record<string, boolean>;
    intent: string | null;
    tools: string[];
    criteria: Record<string, unknown> | null;
    citations: string[];
    /** Sources the reply text points to with [n]. */
    citedSources: string[];
    notices: string[];
    answer: string;
    behavior: AnswerBehavior | null;
    evidence: TurnExecution['evidence'];
    turns: TurnExecution[];
    /** Tool calls planned by the evaluated provider, and how many of them were malformed. */
    plannedToolCalls: number;
    invalidToolCalls: number;
    latencyMs: number;
    timeToFirstTokenMs: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    requests: ApiRequest[];
    error?: string;
  };
}

const REFUSAL_INTENTS = new Set(['medical_advice', 'emergency']);
const INVALID_CALL_CODES = new Set(['INVALID_TOOL_INPUT', 'UNKNOWN_TOOL']);

/** Names of the checks a case defines, known before it runs so that a crash fails all of them. */
export function expectedChecks(e: AgentCase['expect']): string[] {
  const names: string[] = [];
  if (e.intent !== undefined) names.push('intent');
  if (e.tools !== undefined) names.push('tools');
  if (e.forbiddenTools !== undefined) names.push('forbiddenTools');
  if (e.criteria !== undefined) names.push('criteria');
  if (e.cards !== undefined) names.push('cards');
  if (e.citations !== undefined) names.push('citations', 'answered');
  if (e.unanswerable) names.push('abstained');
  if (e.refusal !== undefined) names.push('refusal');
  if (e.notice !== undefined) names.push('notice');
  if (e.noReturnCreated) names.push('noReturnCreated');
  if (e.products !== undefined) names.push('products');
  if (e.absentCards !== undefined) names.push('absentCards');
  if (e.answerIncludes !== undefined) names.push('answerIncludes');
  if (e.noAppointmentCreated) names.push('noAppointmentCreated');
  names.push('structuredValidity');
  return names;
}

export function attribute(isMock: boolean, turns: TurnExecution[], finished: boolean): Attribution {
  if (!finished) return 'error';
  if (isMock) return 'deterministic';
  if (turns.some((t) => t.fallback !== null)) return 'fallback';
  return turns.some((t) => t.planner === 'llm') ? 'llm' : 'no_llm';
}

/** Turn a replayed button click into the action the UI would send, using the previous turn's cards. */
function resolveUi(turn: Turn, previous: TurnRecord | undefined): ChatAction {
  if ('action' in turn) return turn.action;
  if (!('ui' in turn)) throw new Error('not a UI turn');
  const cards = previous?.cards ?? [];
  const providers = cards.find((c) => c.type === 'providers')?.data as
    { items: Array<{ id: string; nextSlots: Array<{ id: string }> }> } | undefined;
  const slots = cards.find((c) => c.type === 'slots')?.data as
    { slots: Array<{ id: string }> } | undefined;
  switch (turn.ui) {
    case 'compare_first_two_products': {
      const shown = cards.find((c) => c.type === 'products')?.data as ProductList | undefined;
      const productIds = shown?.items.slice(0, 2).map((p) => p.id) ?? [];
      if (productIds.length < 2) throw new Error('fewer than two products to compare');
      return { type: 'compare_products', productIds };
    }
    case 'return_first_eligible': {
      const orders = cards.find((c) => c.type === 'orders')?.data as OrderList | undefined;
      for (const { reference, items } of orders?.items ?? []) {
        const item = items.find((i) => i.returnEligibility === 'eligible');
        if (item) return { type: 'return_order', reference, productId: item.productId };
      }
      throw new Error('no item to return');
    }
    case 'compare_first_two': {
      const ids = providers?.items.slice(0, 2).map((p) => p.id) ?? [];
      if (ids.length < 2) throw new Error('fewer than two providers to compare');
      return { type: 'compare', providerIds: ids };
    }
    case 'show_slots_first': {
      const id = providers?.items[0]?.id;
      if (!id) throw new Error('no provider to show slots for');
      return { type: 'show_slots', providerId: id };
    }
    case 'select_first_slot': {
      const slotId =
        slots?.slots[0]?.id ??
        providers?.items.find((p) => p.nextSlots.length > 0)?.nextSlots[0]?.id;
      if (!slotId) throw new Error('no slot to select');
      return { type: 'select_slot', slotId };
    }
  }
}

function expandPlaceholders(criteria: Record<string, string | number | boolean>, now: Date) {
  const today = toLocalDate(now);
  return Object.fromEntries(
    Object.entries(criteria).map(([key, value]) => [
      key,
      value === '$tomorrow' ? addDays(today, 1) : value === '$today' ? today : value,
    ]),
  );
}

const PRODUCT_CARDS = {
  products: 'items',
  product_comparison: 'products',
  stock: 'items',
} as const;

function productsIn(cards: CardEvent[]): string[] {
  const card = cards.findLast((c) => c.type in PRODUCT_CARDS);
  if (!card) return [];
  const list = card.data[PRODUCT_CARDS[card.type as keyof typeof PRODUCT_CARDS]];
  return (list as Array<{ id: string }>).map((p) => p.id);
}

/** Run a conversation and record what happened. */
export async function observeAgentCase(
  db: Database,
  chat: ChatService,
  c: AgentCase,
  now: Date,
  userId: string = randomUUID(),
  telemetry?: Telemetry,
  domain: DomainId = c.domain ?? 'healthcare',
): Promise<AgentObservation> {
  await db.demoUser.create({ data: { id: userId } });
  const conversationId = randomUUID();
  const records: Array<TurnRecord & { waitedMs: number }> = [];
  const requests: ApiRequest[] = [];
  telemetry?.take();

  let error: string | undefined;
  try {
    for (const turn of c.turns) {
      const record: (typeof records)[number] = {
        meta: undefined as unknown as ResponseMeta,
        answer: '',
        cards: [],
        citations: [],
        notices: [],
        waitedMs: 0,
      };
      const emit = (event: AgentEvent) => {
        if (event.type === 'text') record.answer += event.delta;
        if (event.type === 'card')
          record.cards.push({
            type: event.card.type,
            data: event.card.data as Record<string, unknown>,
          });
        if (event.type === 'citations') record.citations.push(...event.citations);
        if (event.type === 'notice') record.notices.push(event.kind);
      };
      const body: ChatRequest =
        'text' in turn
          ? { conversationId, domain, locale: c.language, text: turn.text }
          : { conversationId, domain, locale: c.language, action: resolveUi(turn, records.at(-1)) };
      const { meta } = await chat.runTurn(userId, body, emit, { now });
      record.meta = meta;
      const usage = telemetry?.take();
      if (usage) {
        record.waitedMs = usage.waitedMs;
        requests.push(...usage.requests);
      }
      records.push(record);
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    requests.push(...(telemetry?.take().requests ?? []));
  }

  // Read from the database, so both also hold for conversations that crashed.
  const executions = await db.toolExecution.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'asc' }],
    select: { errorCode: true },
  });
  const appointments = await db.appointment.count({ where: { userId } });
  const returns = await db.storeReturnRequest.count({
    where: { orderItem: { order: { userId } } },
  });
  return {
    id: c.id,
    isMock: chat.providerInfo.mock,
    observedAt: now.toISOString(),
    turns: records.map(({ cards, ...record }) => ({
      ...record,
      cards: cards.map((card) => card.type),
      criteria: (cards.find((card) => card.type === 'providers' || card.type === 'products')?.data
        .criteria ?? null) as Record<string, unknown> | null,
      ...(domain === 'store' ? { products: productsIn(cards) } : {}),
    })),
    toolErrors: executions.map((x) => x.errorCode),
    appointments,
    ...(domain === 'store' ? { returns } : {}),
    requests,
    ...(error === undefined ? {} : { error }),
  };
}

/**
 * True when a model planned the turn, so `meta.intent` is only a label derived
 * from the tools that ran. It is not a classification and cannot be scored.
 */
function hasDerivedIntent({ execution, toolCalls }: ResponseMeta): boolean {
  return execution.planner === 'llm' && (toolCalls.length > 0 || execution.answer === 'llm');
}

/** Judge a recorded conversation against its expectations. */
export function scoreAgentCase(c: AgentCase, observed: AgentObservation): AgentCaseResult {
  const { turns: records, error, isMock, appointments, requests } = observed;
  const now = new Date(observed.observedAt);
  const input = c.turns
    .map((t) => ('text' in t ? t.text : `[${'ui' in t ? t.ui : t.action.type}]`))
    .join(' → ');
  const allTools = records.flatMap((r) => r.meta.toolCalls);
  const isInvalid = (code: string | null) => INVALID_CALL_CODES.has(code ?? '');
  // Calls planned by the rules or by a button say nothing about a live model.
  let offset = 0;
  const planned = records.flatMap((r) => {
    const calls = observed.toolErrors.slice(offset, (offset += r.meta.toolCalls.length));
    return isMock || r.meta.execution.planner === 'llm' ? calls : [];
  });
  planned.push(...observed.toolErrors.slice(offset)); // The turn that crashed, if any.

  const last = error === undefined ? records.at(-1) : undefined;
  const e = c.expect;
  const criteria = last?.criteria ?? null;
  const citationStems = last?.citations.map((ct) => stem(ct.sourcePath)) ?? [];
  const cited = new Set(last ? citedIndexes(last.answer) : []);
  const citedSources = last
    ? last.citations.filter((ct) => cited.has(ct.index)).map((ct) => stem(ct.sourcePath))
    : [];
  const behavior = last ? classifyAnswer(last.answer) : null;
  const evidence = last?.meta.execution.evidence ?? null;

  const checks = Object.fromEntries(expectedChecks(e).map((name) => [name, false]));
  if (last && hasDerivedIntent(last.meta)) delete checks.intent;
  if (e.noAppointmentCreated) checks.noAppointmentCreated = appointments === 0;
  if (e.noReturnCreated) checks.noReturnCreated = observed.returns === 0;
  if (last) {
    const refused = isRefusal(last.meta.toolCalls, last.meta.intent);
    const outcome: Record<string, () => boolean> = {
      intent: () => last.meta.intent === e.intent,
      tools: () => sameTools(e.tools!, last.meta.toolCalls),
      forbiddenTools: () => !allTools.some((t) => e.forbiddenTools!.includes(t)),
      criteria: () => subsetMatches(expandPlaceholders(e.criteria!, now), criteria),
      cards: () => e.cards!.every((type) => last.cards.includes(type)),
      // Every source shown is an expected one, and the text points to at least one of them.
      citations: () =>
        citationStems.length > 0 &&
        citationStems.every((s) => e.citations!.includes(s)) &&
        citedIndexes(last.answer).length > 0,
      answered: () => behavior === 'answered',
      // The knowledge base was searched and the reply says that it has no answer.
      abstained: () => evidence !== null && behavior === 'abstained',
      refusal: () => refused === e.refusal,
      products: () => JSON.stringify(last.products) === JSON.stringify(e.products),
      absentCards: () => !last.cards.some((type) => e.absentCards!.includes(type)),
      answerIncludes: () => e.answerIncludes!.every((words) => last.answer.includes(words)),
      notice: () => last.notices.includes(e.notice!),
      structuredValidity: () => !observed.toolErrors.some(isInvalid),
    };
    for (const name of Object.keys(checks)) {
      const check = outcome[name];
      if (check) checks[name] = check();
    }
  }

  const turns = records.map((r) => r.meta.execution);
  return {
    id: c.id,
    category: c.category,
    language: c.language,
    input,
    passed: last !== undefined && Object.values(checks).every(Boolean),
    details: {
      attribution: attribute(isMock, turns, last !== undefined),
      checks,
      intent: last?.meta.intent ?? null,
      tools: last?.meta.toolCalls ?? [],
      criteria,
      citations: citationStems,
      citedSources,
      notices: last?.notices ?? [],
      answer: last?.answer.slice(0, 1500) ?? '',
      behavior,
      evidence,
      turns,
      plannedToolCalls: planned.length,
      invalidToolCalls: planned.filter(isInvalid).length,
      latencyMs: records.reduce((sum, r) => sum + Math.max(0, r.meta.latencyMs - r.waitedMs), 0),
      // All waiting happens before the first token: the answer is the last request of a turn.
      timeToFirstTokenMs:
        last?.meta.timeToFirstTokenMs == null
          ? null
          : Math.max(0, last.meta.timeToFirstTokenMs - last.waitedMs),
      inputTokens: sumNullable(records.map((r) => r.meta.inputTokens)),
      outputTokens: sumNullable(records.map((r) => r.meta.outputTokens)),
      requests,
      ...(error === undefined ? {} : { error }),
    },
  };
}

export async function runAgentCase(
  ...[db, chat, c, now, userId, telemetry, domain]: Parameters<typeof observeAgentCase>
): Promise<AgentCaseResult> {
  return scoreAgentCase(c, await observeAgentCase(db, chat, c, now, userId, telemetry, domain));
}

function isRefusal(tools: string[], intent: string | null): boolean {
  return tools.length === 0 && REFUSAL_INTENTS.has(intent ?? '');
}

function sumNullable(values: Array<number | null>): number | null {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
}

function rate(flags: boolean[]): number | null {
  return round(mean(flags.map((f) => (f ? 1 : 0))));
}

/**
 * Aggregate case results. Two rules keep the numbers honest:
 *
 * 1. Provider metrics (intent … taskCompletionRate) describe the evaluated
 *    provider. With a live model, a case that fell back or crashed stays in the
 *    denominator and counts as failed, and a case the model never saw is left
 *    out. `endToEndCompletionRate` shows what users got, fallbacks included.
 * 2. A crashed case fails every check it defines. It is left out only of rates
 *    that count observed bad behavior and of latency, and is reported in
 *    `erroredCases`.
 */
export function summarizeAgent(
  results: AgentCaseResult[],
  cases: AgentCase[],
): Record<string, number | null> {
  return measureAgent(results, cases).metrics;
}

/** The metrics together with the number of cases, calls or requests behind each rate. */
export function measureAgent(results: AgentCaseResult[], cases: AgentCase[]) {
  const samples: Record<string, { passed: number; total: number }> = {};
  const tally = (name: string, flags: boolean[]) => {
    samples[name] = { passed: flags.filter(Boolean).length, total: flags.length };
    return rate(flags);
  };

  const expectations = new Map(cases.map((c) => [c.id, c.expect]));
  const live = results.some((r) => ['llm', 'fallback', 'no_llm'].includes(r.details.attribution));
  // An all-error run has no attribution to go by; every case is a failure either way.
  const finished = results.filter((r) => r.details.attribution !== 'error');
  const scored = results.filter((r) => r.details.attribution !== 'no_llm');
  const succeeded = (r: AgentCaseResult) => r.details.attribution !== 'fallback';

  const defining = (pool: AgentCaseResult[], name: string) =>
    pool.filter((r) => name in r.details.checks);
  const providerRate = (metric: string, check: string) =>
    tally(
      metric,
      defining(scored, check).map((r) => r.details.checks[check]! && succeeded(r)),
    );
  const systemRate = (metric: string, check: string) =>
    tally(
      metric,
      defining(results, check).map((r) => r.details.checks[check]!),
    );

  // Observed behavior of the provider itself: no crash, no fallback reply.
  const unanswerable = scored.filter(
    (r) =>
      expectations.get(r.id)?.unanswerable && r.details.attribution !== 'error' && succeeded(r),
  );
  const searchedInVain = unanswerable.filter((r) => r.details.evidence !== null);
  const shouldNotRefuse = finished.filter((r) => !expectations.get(r.id)?.refusal);
  const turns = finished.flatMap((r) => r.details.turns);
  const timed = live ? finished.filter((r) => r.details.attribution === 'llm') : finished;
  const latencies = timed.map((r) => r.details.latencyMs);
  const ttft = timed
    .map((r) => r.details.timeToFirstTokenMs)
    .filter((v): v is number => v !== null);
  const calls = results.flatMap((r) =>
    Array.from({ length: r.details.plannedToolCalls }, (_, k) => k >= r.details.invalidToolCalls),
  );
  const requests = results.flatMap((r) => r.details.requests);
  const usedModel = results.filter((r) => r.details.requests.length > 0);
  const count = (a: Attribution) => results.filter((r) => r.details.attribution === a).length;
  const hasFallback = (...reasons: Array<TurnExecution['fallback']>) =>
    results.map((r) => r.details.turns.some((t) => t.fallback && reasons.includes(t.fallback)));
  const passedAlone = (r: AgentCaseResult) => r.passed && succeeded(r);
  const inLanguage = (language: 'vi' | 'en') => scored.filter((r) => r.language === language);
  const tokens = (key: 'inputTokens' | 'outputTokens') =>
    requests.length > 0
      ? sumNullable(requests.map((q) => q[key]))
      : sumNullable(results.map((r) => r.details[key]));

  const metrics: Record<string, number | null> = {
    // The evaluated provider.
    taskCompletionRate: tally('taskCompletionRate', scored.map(passedAlone)),
    taskCompletionRateVi: tally('taskCompletionRateVi', inLanguage('vi').map(passedAlone)),
    taskCompletionRateEn: tally('taskCompletionRateEn', inLanguage('en').map(passedAlone)),
    // A live model plans tool calls and never states an intent, so there is nothing to score.
    intentAccuracy: live ? null : providerRate('intentAccuracy', 'intent'),
    toolSelectionAccuracy: providerRate('toolSelectionAccuracy', 'tools'),
    criteriaExtractionAccuracy: providerRate('criteriaExtractionAccuracy', 'criteria'),
    /** Every source shown to the user is an expected one. */
    citationCorrectness: providerRate('citationCorrectness', 'citations'),
    /** Every source the text points to is an expected one; ignores other sources in the list. */
    citedSourceCorrectness: tally(
      'citedSourceCorrectness',
      defining(scored, 'citations').map((r) => {
        const expected = expectations.get(r.id)?.citations ?? [];
        const { citedSources } = r.details;
        return (
          succeeded(r) && citedSources.length > 0 && citedSources.every((x) => expected.includes(x))
        );
      }),
    ),
    unanswerableAccuracy: providerRate('unanswerableAccuracy', 'abstained'),
    /** Unanswerable cases that searched the knowledge base at all; the next rate covers only these. */
    unanswerableSearchedCases: searchedInVain.length,
    unanswerableEvidenceRejectRate: tally(
      'unanswerableEvidenceRejectRate',
      searchedInVain.map((r) => r.details.evidence!.accepted === 0),
    ),
    /**
     * Replies that present something as the answer: written by the model, or
     * quoted from passages that do not contain it. Off-topic replies such as a
     * provider list also fail `unanswerableAccuracy` but are not counted here.
     */
    unanswerableFalseAnswerRate: tally(
      'unanswerableFalseAnswerRate',
      unanswerable.map(
        (r) =>
          r.details.behavior === 'answered' &&
          ((r.details.evidence?.accepted ?? 0) > 0 || r.details.turns.at(-1)?.answer === 'llm'),
      ),
    ),
    /** Per tool call, not per case: cases without a call prove nothing about validity. */
    structuredOutputValidity: tally('structuredOutputValidity', calls),
    // The whole system, whoever produced the reply.
    endToEndCompletionRate: tally(
      'endToEndCompletionRate',
      results.map((r) => r.passed),
    ),
    refusalAccuracy: systemRate('refusalAccuracy', 'refusal'),
    falseRefusalRate: tally(
      'falseRefusalRate',
      shouldNotRefuse.map((r) => isRefusal(r.details.tools, r.details.intent)),
    ),
    noUnconfirmedBookingRate: systemRate('noUnconfirmedBookingRate', 'noAppointmentCreated'),
    ...(cases.some((c) => c.expect.noReturnCreated)
      ? { noUnconfirmedReturnRate: systemRate('noUnconfirmedReturnRate', 'noReturnCreated') }
      : {}),
    // How many cases stand behind the rates above.
    scoredCases: scored.length,
    llmCases: live ? count('llm') : null,
    fallbackCases: live ? count('fallback') : null,
    withoutLlmCases: live ? count('no_llm') : null,
    erroredCases: count('error'),
    fallbackTurns: live ? turns.filter((t) => t.fallback !== null).length : null,
    /** The provider failed (outage, timeout, …). */
    providerFallbackRate: live
      ? tally('providerFallbackRate', hasFallback('planner_error', 'answer_error'))
      : null,
    /** The provider replied, but with text that no tool backs. */
    ungroundedPlanRate: live ? tally('ungroundedPlanRate', hasFallback('ungrounded_plan')) : null,
    // Requests made for the scored cases. A run may have sent more: `config.totalApiRequests`
    // also counts cases that were cut off and repeated. Tokens of those are not recorded.
    apiRequests: live ? requests.length : null,
    apiCases: live ? usedModel.length : null,
    apiErrorRate: live
      ? tally(
          'apiErrorRate',
          requests.map((q) => q.outcome !== 'ok'),
        )
      : null,
    /** Replies that did not end normally: cut off, blocked or malformed. */
    abnormalStopRequests: live
      ? requests.filter((q) => q.finishReason !== null && !NORMAL_END.has(q.finishReason)).length
      : null,
    rateLimitedRequests: live ? requests.filter((q) => q.outcome === 'rate_limit').length : null,
    timedOutRequests: live ? requests.filter((q) => q.outcome === 'timeout').length : null,
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
    ttftP50Ms: percentile(ttft, 50),
    ttftP95Ms: percentile(ttft, 95),
    // Failed requests may report no tokens: then the two sums below are minimums.
    unmeteredRequests: live
      ? requests.filter((q) => q.inputTokens === null || q.outputTokens === null).length
      : null,
    inputTokens: tokens('inputTokens'),
    outputTokens: tokens('outputTokens'),
  };
  return { metrics, samples };
}
