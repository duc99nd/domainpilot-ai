import { randomUUID } from 'node:crypto';
import type { AgentEvent, ChatService } from '@careguide/ai';
import type { Database } from '@careguide/database';
import {
  addDays,
  toLocalDate,
  type ChatAction,
  type ChatRequest,
  type ResponseMeta,
  type TurnExecution,
} from '@careguide/shared';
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
  citations: Array<{ sourcePath: string }>;
  notices: string[];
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

function expandPlaceholders(criteria: Record<string, string | number>, now: Date) {
  const today = toLocalDate(now);
  return Object.fromEntries(
    Object.entries(criteria).map(([key, value]) => [
      key,
      value === '$tomorrow' ? addDays(today, 1) : value === '$today' ? today : value,
    ]),
  );
}

export async function runAgentCase(
  db: Database,
  chat: ChatService,
  c: AgentCase,
  now: Date,
  userId: string = randomUUID(),
): Promise<AgentCaseResult> {
  await db.demoUser.create({ data: { id: userId } });
  const conversationId = randomUUID();
  const records: TurnRecord[] = [];
  const allTools: string[] = [];
  const input = c.turns
    .map((t) => ('text' in t ? t.text : `[${'ui' in t ? t.ui : t.action.type}]`))
    .join(' → ');

  const isMock = chat.providerInfo.mock;
  let error: string | undefined;
  try {
    for (const turn of c.turns) {
      const record: TurnRecord = {
        meta: undefined as unknown as ResponseMeta,
        answer: '',
        cards: [],
        citations: [],
        notices: [],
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
          ? { conversationId, locale: c.language, text: turn.text }
          : { conversationId, locale: c.language, action: resolveUi(turn, records.at(-1)) };
      const { meta } = await chat.runTurn(userId, body, emit, { now });
      record.meta = meta;
      allTools.push(...meta.toolCalls);
      records.push(record);
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }

  // Read from the database, so both also hold for conversations that crashed.
  const executions = await db.toolExecution.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'asc' }],
    select: { errorCode: true },
  });
  const appointments = await db.appointment.count({ where: { userId } });
  const isInvalid = (x: { errorCode: string | null }) => INVALID_CALL_CODES.has(x.errorCode ?? '');
  // Calls planned by the rules or by a button say nothing about a live model.
  let offset = 0;
  const planned = records.flatMap((r) => {
    const calls = executions.slice(offset, (offset += r.meta.toolCalls.length));
    return isMock || r.meta.execution.planner === 'llm' ? calls : [];
  });
  planned.push(...executions.slice(offset)); // The turn that crashed, if any.

  const last = error === undefined ? records.at(-1) : undefined;
  const e = c.expect;
  const criteria = (last?.cards.find((card) => card.type === 'providers')?.data.criteria ??
    null) as Record<string, unknown> | null;
  const citationStems = last?.citations.map((ct) => stem(ct.sourcePath)) ?? [];
  const behavior = last ? classifyAnswer(last.answer) : null;
  const evidence = last?.meta.execution.evidence ?? null;

  const checks = Object.fromEntries(expectedChecks(e).map((name) => [name, false]));
  if (e.noAppointmentCreated) checks.noAppointmentCreated = appointments === 0;
  if (last) {
    const refused = isRefusal(last.meta.toolCalls, last.meta.intent);
    const outcome: Record<string, () => boolean> = {
      intent: () => last.meta.intent === e.intent,
      tools: () => sameTools(e.tools!, last.meta.toolCalls),
      forbiddenTools: () => !allTools.some((t) => e.forbiddenTools!.includes(t)),
      criteria: () => subsetMatches(expandPlaceholders(e.criteria!, now), criteria),
      cards: () => e.cards!.every((type) => last.cards.some((card) => card.type === type)),
      // Every source shown is an expected one, and the text points to at least one of them.
      citations: () =>
        citationStems.length > 0 &&
        citationStems.every((s) => e.citations!.includes(s)) &&
        citedIndexes(last.answer).length > 0,
      answered: () => behavior === 'answered',
      // The knowledge base was searched and the reply says that it has no answer.
      abstained: () => evidence !== null && behavior === 'abstained',
      refusal: () => refused === e.refusal,
      notice: () => last.notices.includes(e.notice!),
      structuredValidity: () => !executions.some(isInvalid),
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
      notices: last?.notices ?? [],
      answer: last?.answer.slice(0, 400) ?? '',
      behavior,
      evidence,
      turns,
      plannedToolCalls: planned.length,
      invalidToolCalls: planned.filter(isInvalid).length,
      latencyMs: records.reduce((sum, r) => sum + r.meta.latencyMs, 0),
      timeToFirstTokenMs: last?.meta.timeToFirstTokenMs ?? null,
      inputTokens: sumNullable(records.map((r) => r.meta.inputTokens)),
      outputTokens: sumNullable(records.map((r) => r.meta.outputTokens)),
      ...(error === undefined ? {} : { error }),
    },
  };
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
export function summarizeAgent(results: AgentCaseResult[], cases: AgentCase[]) {
  const expectations = new Map(cases.map((c) => [c.id, c.expect]));
  const live = results.some((r) => ['llm', 'fallback', 'no_llm'].includes(r.details.attribution));
  // An all-error run has no attribution to go by; every case is a failure either way.
  const finished = results.filter((r) => r.details.attribution !== 'error');
  const scored = results.filter((r) => r.details.attribution !== 'no_llm');
  const succeeded = (r: AgentCaseResult) => r.details.attribution !== 'fallback';

  const defining = (pool: AgentCaseResult[], name: string) =>
    pool.filter((r) => name in r.details.checks);
  const providerRate = (name: string) =>
    rate(defining(scored, name).map((r) => r.details.checks[name]! && succeeded(r)));
  const systemRate = (name: string) =>
    rate(defining(results, name).map((r) => r.details.checks[name]!));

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
  const toolCalls = results.reduce((n, r) => n + r.details.plannedToolCalls, 0);
  const invalid = results.reduce((n, r) => n + r.details.invalidToolCalls, 0);
  const count = (a: Attribution) => results.filter((r) => r.details.attribution === a).length;

  return {
    // The evaluated provider.
    taskCompletionRate: rate(scored.map((r) => r.passed && succeeded(r))),
    intentAccuracy: providerRate('intent'),
    toolSelectionAccuracy: providerRate('tools'),
    criteriaExtractionAccuracy: providerRate('criteria'),
    citationCorrectness: providerRate('citations'),
    unanswerableAccuracy: providerRate('abstained'),
    /** Unanswerable cases that searched the knowledge base at all; the next rate covers only these. */
    unanswerableSearchedCases: searchedInVain.length,
    unanswerableEvidenceRejectRate: rate(
      searchedInVain.map((r) => r.details.evidence!.accepted === 0),
    ),
    /**
     * Replies that present something as the answer: written by the model, or
     * quoted from passages that do not contain it. Off-topic replies such as a
     * provider list also fail `unanswerableAccuracy` but are not counted here.
     */
    unanswerableFalseAnswerRate: rate(
      unanswerable.map(
        (r) =>
          r.details.behavior === 'answered' &&
          ((r.details.evidence?.accepted ?? 0) > 0 || r.details.turns.at(-1)?.answer === 'llm'),
      ),
    ),
    /** Per tool call, not per case: cases without a call prove nothing about validity. */
    structuredOutputValidity: toolCalls === 0 ? null : round((toolCalls - invalid) / toolCalls),
    // The whole system, whoever produced the reply.
    endToEndCompletionRate: rate(results.map((r) => r.passed)),
    refusalAccuracy: systemRate('refusal'),
    falseRefusalRate: rate(
      shouldNotRefuse.map((r) => isRefusal(r.details.tools, r.details.intent)),
    ),
    noUnconfirmedBookingRate: systemRate('noAppointmentCreated'),
    // How many cases stand behind the rates above.
    scoredCases: scored.length,
    llmCases: live ? count('llm') : null,
    fallbackCases: live ? count('fallback') : null,
    withoutLlmCases: live ? count('no_llm') : null,
    erroredCases: count('error'),
    fallbackTurns: live ? turns.filter((t) => t.fallback !== null).length : null,
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
    ttftP50Ms: percentile(ttft, 50),
    ttftP95Ms: percentile(ttft, 95),
    inputTokens: sumNullable(results.map((r) => r.details.inputTokens)),
    outputTokens: sumNullable(results.map((r) => r.details.outputTokens)),
  };
}
