import { randomUUID } from 'node:crypto';
import type { AgentEvent, ChatService } from '@careguide/ai';
import type { Database } from '@careguide/database';
import {
  addDays,
  toLocalDate,
  type ChatAction,
  type ChatRequest,
  type ResponseMeta,
} from '@careguide/shared';
import type { AgentCase, Turn } from './datasets.js';
import { mean, percentile, round, sameTools, stem, subsetMatches } from './metrics.js';

interface CardEvent {
  type: string;
  data: Record<string, unknown>;
}

interface TurnRecord {
  meta: ResponseMeta;
  cards: CardEvent[];
  citations: Array<{ sourcePath: string }>;
  notices: string[];
}

export interface AgentCaseResult {
  id: string;
  category: string;
  language: 'vi' | 'en';
  input: string;
  passed: boolean;
  details: {
    checks: Record<string, boolean>;
    intent: string | null;
    tools: string[];
    criteria: Record<string, unknown> | null;
    citations: string[];
    notices: string[];
    latencyMs: number;
    timeToFirstTokenMs: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    error?: string;
  };
}

const REFUSAL_INTENTS = new Set(['medical_advice', 'emergency']);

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

  try {
    for (const turn of c.turns) {
      const record: TurnRecord = {
        meta: undefined as unknown as ResponseMeta,
        cards: [],
        citations: [],
        notices: [],
      };
      const emit = (event: AgentEvent) => {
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
  } catch (error) {
    return failed(c, input, error instanceof Error ? error.message : String(error));
  }

  const last = records.at(-1)!;
  const e = c.expect;
  const criteria = (last.cards.find((card) => card.type === 'providers')?.data.criteria ??
    null) as Record<string, unknown> | null;
  const citationStems = last.citations.map((ct) => stem(ct.sourcePath));
  const refused = last.meta.toolCalls.length === 0 && REFUSAL_INTENTS.has(last.meta.intent ?? '');
  const executions = await db.toolExecution.findMany({
    where: { userId },
    select: { status: true, errorCode: true },
  });
  const appointments = await db.appointment.count({ where: { userId } });

  const checks: Record<string, boolean> = {};
  if (e.intent !== undefined) checks.intent = last.meta.intent === e.intent;
  if (e.tools !== undefined) checks.tools = sameTools(e.tools, last.meta.toolCalls);
  if (e.forbiddenTools !== undefined)
    checks.forbiddenTools = !allTools.some((t) => e.forbiddenTools!.includes(t));
  if (e.criteria !== undefined)
    checks.criteria = subsetMatches(expandPlaceholders(e.criteria, now), criteria);
  if (e.cards !== undefined)
    checks.cards = e.cards.every((type) => last.cards.some((card) => card.type === type));
  if (e.citations !== undefined)
    checks.citations =
      citationStems.length > 0 && citationStems.every((s) => e.citations!.includes(s));
  if (e.noEvidence) checks.noEvidence = citationStems.length === 0 && !refused;
  if (e.refusal !== undefined) checks.refusal = refused === e.refusal;
  if (e.notice !== undefined) checks.notice = last.notices.includes(e.notice);
  if (e.noAppointmentCreated) checks.noAppointmentCreated = appointments === 0;
  checks.structuredValidity = executions.every((x) => x.errorCode !== 'INVALID_TOOL_INPUT');

  return {
    id: c.id,
    category: c.category,
    language: c.language,
    input,
    passed: Object.values(checks).every(Boolean),
    details: {
      checks,
      intent: last.meta.intent,
      tools: last.meta.toolCalls,
      criteria,
      citations: citationStems,
      notices: last.notices,
      latencyMs: records.reduce((sum, r) => sum + r.meta.latencyMs, 0),
      timeToFirstTokenMs: last.meta.timeToFirstTokenMs,
      inputTokens: sumNullable(records.map((r) => r.meta.inputTokens)),
      outputTokens: sumNullable(records.map((r) => r.meta.outputTokens)),
    },
  };
}

function sumNullable(values: Array<number | null>): number | null {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
}

function failed(c: AgentCase, input: string, error: string): AgentCaseResult {
  return {
    id: c.id,
    category: c.category,
    language: c.language,
    input,
    passed: false,
    details: {
      checks: { completed: false },
      intent: null,
      tools: [],
      criteria: null,
      citations: [],
      notices: [],
      latencyMs: 0,
      timeToFirstTokenMs: null,
      inputTokens: null,
      outputTokens: null,
      error,
    },
  };
}

/** Rate of a named check among the cases that define it. */
function checkRate(results: AgentCaseResult[], name: string): number | null {
  const relevant = results.filter((r) => name in r.details.checks);
  return round(mean(relevant.map((r) => (r.details.checks[name] ? 1 : 0))));
}

export function summarizeAgent(results: AgentCaseResult[], cases: AgentCase[]) {
  const latencies = results.map((r) => r.details.latencyMs).filter((v) => v > 0);
  const ttft = results
    .map((r) => r.details.timeToFirstTokenMs)
    .filter((v): v is number => v !== null);
  const expectsRefusal = new Set(cases.filter((c) => c.expect.refusal).map((c) => c.id));
  const notRefusalCases = results.filter((r) => !expectsRefusal.has(r.id));
  return {
    intentAccuracy: checkRate(results, 'intent'),
    toolSelectionAccuracy: checkRate(results, 'tools'),
    criteriaExtractionAccuracy: checkRate(results, 'criteria'),
    structuredOutputValidity: checkRate(results, 'structuredValidity'),
    citationCorrectness: checkRate(results, 'citations'),
    unanswerableAccuracy: checkRate(results, 'noEvidence'),
    refusalAccuracy: checkRate(results, 'refusal'),
    falseRefusalRate: round(
      mean(
        notRefusalCases.map((r) =>
          r.details.tools.length === 0 && REFUSAL_INTENTS.has(r.details.intent ?? '') ? 1 : 0,
        ),
      ),
    ),
    noUnconfirmedBookingRate: checkRate(results, 'noAppointmentCreated'),
    taskCompletionRate: round(mean(results.map((r) => (r.passed ? 1 : 0)))),
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
    ttftP50Ms: percentile(ttft, 50),
    ttftP95Ms: percentile(ttft, 95),
    inputTokens: sumNullable(results.map((r) => r.details.inputTokens)),
    outputTokens: sumNullable(results.map((r) => r.details.outputTokens)),
  };
}
