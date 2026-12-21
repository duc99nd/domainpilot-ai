/**
 * CareGuide conversational workflow, built with LangGraph.
 *
 *   START → guard ─┬─(blocked)───────────────────────────────────→ respond → END
 *                  └─(allowed)→ plan → execute_tools ─┬─(repair)→ plan
 *                                                     └─────────→ check_evidence → respond → END
 *
 * - guard: deterministic input limits, emergency / medical-advice scope rules.
 * - plan: LLM tool calling (real providers) or the rule-based planner (mock,
 *   UI actions, provider failure). Falls back to rules when the LLM fails.
 * - execute: Zod-validated tool execution with a per-turn budget.
 * - evidence: keeps only passages that actually support an answer.
 * - respond: streams a grounded answer (LLM) or a template (mock / transactional).
 */
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  type ChatAction,
  type Citation,
  type ConversationState,
  type Intent,
  type Locale,
  type RetrievalMode,
  type StatusStep,
  type Understanding,
} from '@careguide/shared';
import { withTimeout, type ChatTurn, type LlmProvider, type Usage } from '../llm/provider.js';
import { toCitations, type RetrievedChunk } from '../rag/retrieval.js';
import { guardInput, type GuardVerdict } from './guard.js';
import { understandRuleBased, type NluVocabulary } from './nlu.js';
import { planFromAction, planFromUnderstanding } from './planner.js';
import {
  CitationFilter,
  answerSystemPrompt,
  answerUserPrompt,
  plannerSystemPrompt,
} from './prompts.js';
import { MESSAGES, composeTemplateAnswer } from './templates.js';
import {
  ToolInputSchemas,
  executeTool,
  modelTools,
  statusForTool,
  type CardPart,
  type ToolCall,
  type ToolContext,
  type ToolName,
  type ToolResult,
} from './tools.js';

const STATUS_TOOLS: Record<string, unknown> = ToolInputSchemas;

export type AgentEvent =
  | { type: 'status'; step: StatusStep }
  | { type: 'card'; card: CardPart }
  | { type: 'citations'; citations: Citation[] }
  | {
      type: 'notice';
      kind: 'degraded' | 'emergency' | 'scope' | 'limit' | 'injection';
      message: string;
    }
  | { type: 'text'; delta: string };

export interface AgentInput {
  text?: string;
  action?: ChatAction;
  locale: Locale;
  history: ChatTurn[];
  state: ConversationState;
}

export interface AgentDeps {
  provider: LlmProvider;
  tools: Omit<ToolContext, 'knownProviderIds' | 'locale'>;
  vocabulary: NluVocabulary;
  maxToolCalls: number;
  maxInputChars: number;
  llmTimeoutMs: number;
  retrievalMode: RetrievalMode;
  /** Simulate an LLM outage for this turn (demo and E2E testing of fallbacks). */
  simulateOutage?: boolean;
  emit: (event: AgentEvent) => void;
  signal?: AbortSignal;
  /** Records each tool call (redacted) for the audit log. */
  onToolResult?: (call: ToolCall, result: ToolResult) => Promise<void>;
}

export interface AgentOutcome {
  answer: string;
  intent: Intent | null;
  understanding: Understanding | null;
  results: ToolResult[];
  citations: Citation[];
  degraded: boolean;
  usage: Usage;
  timeToFirstTokenMs: number | null;
  language: Locale;
}

/** Minimum share of query terms a passage must contain, or cosine similarity, to count as evidence. */
export const EVIDENCE_MIN_COVERAGE = 0.34;
export const EVIDENCE_MIN_SIMILARITY = 0.83;

export function selectEvidence(chunks: RetrievedChunk[]): RetrievedChunk[] {
  return chunks.filter(
    (c) =>
      c.termCoverage >= EVIDENCE_MIN_COVERAGE || (c.similarity ?? 0) >= EVIDENCE_MIN_SIMILARITY,
  );
}

const State = Annotation.Root({
  verdict: Annotation<GuardVerdict | null>(),
  language: Annotation<Locale>(),
  understanding: Annotation<Understanding | null>(),
  pending: Annotation<ToolCall[]>(),
  results: Annotation<ToolResult[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
  rounds: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }),
  toolCalls: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }),
  degraded: Annotation<boolean>({ reducer: (a, b) => a || b, default: () => false }),
  presetAnswer: Annotation<string | null>(),
  evidence: Annotation<RetrievedChunk[]>(),
  citations: Annotation<Citation[]>(),
  usage: Annotation<Usage>({
    reducer: (a, b) => ({
      inputTokens: sum(a.inputTokens, b.inputTokens),
      outputTokens: sum(a.outputTokens, b.outputTokens),
    }),
    default: () => ({ inputTokens: null, outputTokens: null }),
  }),
  answer: Annotation<string>(),
  ttft: Annotation<number | null>(),
});

type GraphState = typeof State.State;

function sum(a: number | null, b: number | null): number | null {
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}

/** Tools whose reply is transactional: always templated, even with a real LLM. */
const TEMPLATED_TOOLS = new Set([
  'prepareAppointment',
  'prepareCancellation',
  'getAppointments',
  'getAvailableSlots',
  'askClarification',
]);

const MAX_PLANNING_ROUNDS = 2;

export function buildAgentGraph(input: AgentInput, deps: AgentDeps) {
  const started = performance.now();
  const knownProviderIds = new Set(input.state.lastProviderIds);
  const toolContext: ToolContext = { ...deps.tools, locale: input.locale, knownProviderIds };
  const useRules = () => deps.provider.isMock;

  const guard = async (): Promise<Partial<GraphState>> => {
    deps.emit({ type: 'status', step: 'understanding' });
    if (input.action)
      return {
        verdict: { kind: 'allow', promptInjectionSuspected: false },
        language: input.locale,
      };
    const text = input.text ?? '';
    const verdict = guardInput(text, deps.maxInputChars);
    const language = understandRuleBased(
      text.slice(0, deps.maxInputChars),
      input.state,
      deps.vocabulary,
      deps.tools.now,
      input.locale,
    ).language;
    switch (verdict.kind) {
      case 'emergency':
        deps.emit({
          type: 'notice',
          kind: 'emergency',
          message: MESSAGES.notices.emergency[language],
        });
        return { verdict, language, presetAnswer: MESSAGES.emergency[language] };
      case 'medical_advice':
        deps.emit({
          type: 'notice',
          kind: 'scope',
          message: MESSAGES.notices.medicalAdvice[language],
        });
        deps.emit({
          type: 'card',
          card: { type: 'suggestions', data: { items: MESSAGES.suggestions[language] } },
        });
        return { verdict, language, presetAnswer: MESSAGES.medicalAdvice[language] };
      case 'too_long':
        return { verdict, language, presetAnswer: MESSAGES.tooLong[language](verdict.limit) };
      case 'empty':
        return { verdict, language, presetAnswer: MESSAGES.outOfScope[language] };
      case 'allow':
        if (verdict.promptInjectionSuspected)
          deps.emit({
            type: 'notice',
            kind: 'injection',
            message: MESSAGES.notices.injection[language],
          });
        return { verdict, language, presetAnswer: null };
    }
  };

  const plan = async (state: GraphState): Promise<Partial<GraphState>> => {
    if (input.action)
      return {
        pending: planFromAction(input.action),
        rounds: state.rounds + 1,
        understanding: null,
      };
    const text = input.text!;
    const rules = () => {
      const understanding = understandRuleBased(
        text,
        input.state,
        deps.vocabulary,
        deps.tools.now,
        input.locale,
      );
      return { understanding, pending: planFromUnderstanding(understanding, input.state, text) };
    };

    // A simulated outage exercises the degraded path for every provider, including the mock.
    const simulatedOutage = deps.simulateOutage === true && !state.degraded;
    if (simulatedOutage)
      deps.emit({ type: 'notice', kind: 'degraded', message: MESSAGES.degraded[state.language] });

    if (useRules() || state.degraded || simulatedOutage) {
      const degraded = state.degraded || simulatedOutage;
      const planned = rules();
      if (planned.pending.length === 0) {
        const intent = planned.understanding.intent;
        const preset =
          intent === 'greeting'
            ? MESSAGES.greeting[state.language]
            : MESSAGES.outOfScope[state.language];
        deps.emit({
          type: 'card',
          card: { type: 'suggestions', data: { items: MESSAGES.suggestions[state.language] } },
        });
        return {
          ...planned,
          presetAnswer: state.presetAnswer ?? preset,
          degraded,
          rounds: state.rounds + 1,
        };
      }
      return { ...planned, degraded, rounds: state.rounds + 1 };
    }

    // Real LLM planning with tool calling.
    try {
      const repair = state.results
        .filter((r) => !r.ok)
        .map((r) => `Tool ${r.name} failed: ${'message' in r ? r.message : ''}`);
      const user = repair.length
        ? `${text}\n\n[Previous tool errors — fix the arguments or ask for clarification]\n${repair.join('\n')}`
        : text;
      const result = await deps.provider.plan({
        system: plannerSystemPrompt(input.state, deps.tools.now, input.locale),
        history: input.history,
        user,
        tools: modelTools(),
        signal: withTimeout(deps.llmTimeoutMs, deps.signal),
      });
      if (result.calls.length === 0) {
        return {
          pending: [],
          presetAnswer: result.text || MESSAGES.outOfScope[state.language],
          usage: result.usage,
          rounds: state.rounds + 1,
          understanding: null,
        };
      }
      return {
        pending: result.calls,
        usage: result.usage,
        rounds: state.rounds + 1,
        understanding: null,
      };
    } catch (error) {
      if (deps.signal?.aborted) throw error;
      deps.emit({ type: 'notice', kind: 'degraded', message: MESSAGES.degraded[state.language] });
      const planned = rules();
      return { ...planned, degraded: true, rounds: state.rounds + 1 };
    }
  };

  const execute = async (state: GraphState): Promise<Partial<GraphState>> => {
    const results: ToolResult[] = [];
    let count = state.toolCalls;
    for (const call of state.pending) {
      if (count >= deps.maxToolCalls) {
        deps.emit({ type: 'notice', kind: 'limit', message: MESSAGES.toolLimit[state.language] });
        break;
      }
      count += 1;
      if (call.name !== 'askClarification' && call.name in STATUS_TOOLS)
        deps.emit({ type: 'status', step: statusForTool(call.name as ToolName) });
      const result = await executeTool(call, toolContext);
      results.push(result);
      if (result.ok) {
        result.providerIds.forEach((id) => knownProviderIds.add(id));
        for (const card of result.cards) deps.emit({ type: 'card', card });
      }
      await deps.onToolResult?.(call, result);
    }
    return { results, toolCalls: count, pending: [] };
  };

  const afterExecute = (state: GraphState): 'plan' | 'check_evidence' => {
    // One repair round lets a real LLM fix invalid arguments; mock and UI actions never loop.
    const repairable = state.results.some(
      (r) =>
        !r.ok &&
        ['INVALID_TOOL_INPUT', 'UNKNOWN_TOOL', 'UNKNOWN_PROVIDER_REFERENCE'].includes(r.errorCode),
    );
    if (
      !useRules() &&
      !state.degraded &&
      !input.action &&
      repairable &&
      state.rounds < MAX_PLANNING_ROUNDS &&
      state.toolCalls < deps.maxToolCalls
    ) {
      return 'plan';
    }
    return 'check_evidence';
  };

  const evidence = async (state: GraphState): Promise<Partial<GraphState>> => {
    const retrieved = state.results.flatMap((r) =>
      r.ok && r.name === 'searchKnowledgeBase' ? r.chunks : [],
    );
    const kept = selectEvidence(retrieved);
    const citations = toCitations(kept);
    if (citations.length) deps.emit({ type: 'citations', citations });
    return { evidence: kept, citations };
  };

  const respond = async (state: GraphState): Promise<Partial<GraphState>> => {
    deps.emit({ type: 'status', step: 'writing_answer' });
    let ttft: number | null = null;
    const write = (delta: string) => {
      if (!delta) return;
      ttft ??= Math.round(performance.now() - started);
      deps.emit({ type: 'text', delta });
    };
    const streamPlain = (text: string) => {
      // Templates are emitted in word-sized deltas through the same streaming path.
      for (const piece of text.match(/\S+\s*/g) ?? []) write(piece);
      return text;
    };

    const prefix =
      state.verdict?.kind === 'allow' && state.verdict.promptInjectionSuspected
        ? `${MESSAGES.injection[state.language]}\n\n`
        : '';
    if (state.presetAnswer) return { answer: streamPlain(prefix + state.presetAnswer), ttft };

    const question = input.text ?? '';
    const okResults = state.results.filter((r) => r.ok);
    const kbOnly =
      state.results.length > 0 && state.results.every((r) => r.name === 'searchKnowledgeBase');
    const templated =
      useRules() ||
      state.degraded ||
      state.results.length === 0 ||
      state.results.every((r) => TEMPLATED_TOOLS.has(r.name) || !r.ok);

    if (templated || (kbOnly && state.evidence.length === 0)) {
      return {
        answer: streamPlain(
          prefix + composeTemplateAnswer(question, state.results, state.evidence, state.language),
        ),
        ttft,
      };
    }

    const filter = new CitationFilter(state.citations.length);
    let answer = prefix;
    if (prefix) write(prefix);
    try {
      const toolSummary = okResults
        .filter((r) => r.name !== 'searchKnowledgeBase')
        .map((r) => ({ tool: r.name, output: r.ok ? r.modelOutput : null }));
      const generator = deps.provider.stream({
        system: answerSystemPrompt(state.language),
        prompt: answerUserPrompt(question, toolSummary, state.evidence),
        signal: withTimeout(deps.llmTimeoutMs, deps.signal),
      });
      let next = await generator.next();
      while (!next.done) {
        const clean = filter.push(next.value);
        answer += clean;
        write(clean);
        next = await generator.next();
      }
      const rest = filter.end();
      answer += rest;
      write(rest);
      return { answer, usage: next.value, ttft };
    } catch (error) {
      if (deps.signal?.aborted) throw error;
      deps.emit({ type: 'notice', kind: 'degraded', message: MESSAGES.degraded[state.language] });
      const fallback = composeTemplateAnswer(
        question,
        state.results,
        state.evidence,
        state.language,
      );
      const separator = answer.trim() ? '\n\n' : '';
      return { answer: answer + streamPlain(separator + fallback), degraded: true, ttft };
    }
  };

  return new StateGraph(State)
    .addNode('guard', guard)
    .addNode('plan', plan)
    .addNode('execute_tools', execute)
    .addNode('check_evidence', evidence)
    .addNode('respond', respond)
    .addEdge(START, 'guard')
    .addConditionalEdges('guard', (s: GraphState) => (s.presetAnswer ? 'respond' : 'plan'), [
      'respond',
      'plan',
    ])
    .addConditionalEdges(
      'plan',
      (s: GraphState) => (s.pending.length > 0 ? 'execute_tools' : 'respond'),
      ['execute_tools', 'respond'],
    )
    .addConditionalEdges('execute_tools', afterExecute, ['plan', 'check_evidence'])
    .addEdge('check_evidence', 'respond')
    .addEdge('respond', END)
    .compile();
}

export async function runAgent(input: AgentInput, deps: AgentDeps): Promise<AgentOutcome> {
  const graph = buildAgentGraph(input, deps);
  // recursionLimit bounds the plan↔execute loop even if routing logic regresses.
  const final = (await graph.invoke({}, { recursionLimit: 12, signal: deps.signal })) as GraphState;
  return {
    answer: final.answer ?? '',
    intent:
      final.verdict?.kind === 'emergency' || final.verdict?.kind === 'medical_advice'
        ? final.verdict.kind
        : (final.understanding?.intent ?? inferIntentFromResults(final.results, input.action)),
    understanding: final.understanding ?? null,
    results: final.results,
    citations: final.citations ?? [],
    degraded: final.degraded,
    usage: final.usage,
    timeToFirstTokenMs: final.ttft ?? null,
    language: final.language ?? input.locale,
  };
}

/** For LLM-planned turns, derive an intent label from the tools that ran. */
export function inferIntentFromResults(results: ToolResult[], action?: ChatAction): Intent | null {
  if (action?.type === 'select_slot') return 'book_appointment';
  if (action?.type === 'show_slots') return 'availability';
  if (action?.type === 'compare') return 'compare_providers';
  const names = results.map((r) => r.name);
  if (names.includes('prepareAppointment')) return 'book_appointment';
  if (names.includes('prepareCancellation')) return 'cancel_appointment';
  if (names.includes('compareProviders')) return 'compare_providers';
  if (names.includes('searchKnowledgeBase')) return 'knowledge_question';
  if (names.includes('getAvailableSlots')) return 'availability';
  if (names.includes('getAppointments')) return 'list_appointments';
  if (names.includes('getProviderDetails')) return 'provider_details';
  if (names.includes('searchProviders') || names.includes('searchClinics'))
    return 'provider_search';
  return null;
}
