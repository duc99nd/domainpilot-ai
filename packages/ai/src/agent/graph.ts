/**
 * Conversational workflow shared by every assistant domain, built with LangGraph.
 *
 *   START → guard ─┬─(blocked)───────────────────────────────────→ respond → END
 *                  └─(allowed)→ plan → execute_tools ─┬─(repair)→ plan
 *                                                     └─────────→ check_evidence → respond → END
 *
 * What is specific to a business (tools, prompts, rules, wording) comes from the
 * DomainModule passed in; this file must not mention a domain.
 *
 * - guard: deterministic input limits and the refusal rules of the domain.
 * - plan: LLM tool calling (real providers) or the rule-based planner (mock,
 *   UI actions, provider failure). Falls back to rules when the LLM fails.
 *   Planner text without a tool call has no evidence behind it: only a question
 *   back to the user is shown, anything else is re-planned with the rules.
 * - execute: tools of the domain's allowlist only, validated, with a per-turn budget.
 * - evidence: keeps only passages that actually support an answer.
 * - respond: streams an answer written by the LLM only when verified tool data or
 *   accepted evidence exists; otherwise a template (mock / transactional / no evidence).
 *   The source list is sent after the text and holds exactly the passages it cites.
 */
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  normalizeText,
  type ChatAction,
  type Citation,
  type Intent,
  type Locale,
  type RetrievalMode,
  type StatusStep,
  type TurnExecution,
} from '@careguide/shared';
import { DomainError } from '@careguide/domain';
import { classifyProviderError } from '../llm/errors.js';
import { withTimeout, type ChatTurn, type LlmProvider, type Usage } from '../llm/provider.js';
import { selectEvidence } from '../rag/evidence.js';
import { toCitations, type RetrievedChunk } from '../rag/retrieval.js';
import { CLARIFY_TOOL, KNOWLEDGE_TOOL } from './common-tools.js';
import type {
  CardPart,
  DomainModule,
  DomainState,
  DomainTurn,
  RulePlan,
  ToolCall,
  ToolContext,
  ToolResult,
} from './domain.js';
import {
  hasGroundingForAnswer,
  introducesSpecifics,
  isSafeClarification,
  plansLookup,
  vetClarificationCalls,
  withoutRepairedFailures,
  type ClarificationContext,
} from './grounding.js';
import { guardInput, isOffTopicTask, type GuardVerdict } from './guard.js';
import { COMMON_MESSAGES } from './messages.js';
import { CitationFilter, answerUserPrompt, citedIndexes } from './prompts.js';
import { executeTool, findTool, modelTools } from './tool-runtime.js';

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
  state: DomainState;
}

export interface AgentDeps {
  provider: LlmProvider;
  domain: DomainModule;
  tools: Omit<ToolContext, 'knownIds' | 'locale' | 'domain'>;
  maxToolCalls: number;
  maxInputChars: number;
  llmTimeoutMs: number;
  retrievalMode: RetrievalMode;
  /** Simulate an LLM outage for this turn (demo and E2E testing of fallbacks). */
  simulateOutage?: boolean;
  emit: (event: AgentEvent) => void;
  signal?: AbortSignal;
  /**
   * Set when somebody pays for each request of this turn. Returns why the first request was
   * stopped, if it was: the turn then ends with that error instead of an answer by the rules.
   */
  paid?: { refused(): Error | null };
  /** Records each tool call (redacted) for the audit log. */
  onToolResult?: (call: ToolCall, result: ToolResult) => Promise<void>;
}

export interface AgentOutcome {
  answer: string;
  intent: Intent | null;
  results: ToolResult[];
  citations: Citation[];
  degraded: boolean;
  execution: TurnExecution;
  usage: Usage;
  timeToFirstTokenMs: number | null;
  language: Locale;
  /** Conversation state for the next turn. */
  nextState: DomainState;
}

const State = Annotation.Root({
  verdict: Annotation<GuardVerdict | null>(),
  language: Annotation<Locale>(),
  /** What the rules understood; null when a model or a button planned the turn. */
  intent: Annotation<Intent | null>(),
  pending: Annotation<ToolCall[]>(),
  results: Annotation<ToolResult[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
  rounds: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }),
  toolCalls: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }),
  degraded: Annotation<boolean>({ reducer: (a, b) => a || b, default: () => false }),
  planner: Annotation<TurnExecution['planner']>(),
  answeredBy: Annotation<TurnExecution['answer']>(),
  /** The first reason the live provider's output was not used. */
  fallback: Annotation<TurnExecution['fallback']>({
    reducer: (a, b) => a ?? b,
    default: () => null,
  }),
  errorKind: Annotation<TurnExecution['errorKind']>({
    reducer: (a, b) => a ?? b,
    default: () => null,
  }),
  presetAnswer: Annotation<string | null>(),
  evidence: Annotation<RetrievedChunk[]>(),
  /** Only the passages the reply cites, with the numbers used in its text. */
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

const MAX_PLANNING_ROUNDS = 2;

export function buildAgentGraph(input: AgentInput, deps: AgentDeps, turn: DomainTurn) {
  const started = performance.now();
  const { domain } = deps;
  const { messages } = domain;
  const knownIds = new Set(turn.knownIds);
  const toolContext: ToolContext = {
    ...deps.tools,
    domain: domain.id,
    locale: input.locale,
    knownIds,
  };
  const isTemplated = (name: string) => findTool(domain.tools, name)?.templated === true;
  const isLookup = (name: string) => findTool(domain.tools, name)?.lookup === true;
  const suggest = (language: Locale) =>
    deps.emit({
      type: 'card',
      card: { type: 'suggestions', data: { items: [...messages.suggestions[language]] } },
    });
  const useRules = () => deps.provider.isMock;

  const guard = async (): Promise<Partial<GraphState>> => {
    deps.emit({ type: 'status', step: 'understanding' });
    if (input.action)
      return {
        verdict: { kind: 'allow', promptInjectionSuspected: false },
        language: input.locale,
        planner: 'action',
      };
    const text = input.text ?? '';
    const verdict = guardInput(text, deps.maxInputChars, domain);
    const language = turn.detectLanguage(text.slice(0, deps.maxInputChars));
    switch (verdict.kind) {
      case 'refuse': {
        const { notice, answer } = verdict.refusal;
        deps.emit({ type: 'notice', kind: notice.kind, message: notice.message[language] });
        if (verdict.refusal.suggest) suggest(language);
        return { verdict, language, planner: 'guard', presetAnswer: answer[language] };
      }
      case 'too_long':
        return {
          verdict,
          language,
          planner: 'guard',
          presetAnswer: COMMON_MESSAGES.tooLong[language](verdict.limit),
        };
      case 'empty':
        return { verdict, language, planner: 'guard', presetAnswer: messages.outOfScope[language] };
      case 'allow':
        if (verdict.promptInjectionSuspected)
          deps.emit({
            type: 'notice',
            kind: 'injection',
            message: COMMON_MESSAGES.injectionNotice[language],
          });
        return { verdict, language, presetAnswer: null };
    }
  };

  const plan = async (state: GraphState): Promise<Partial<GraphState>> => {
    if (input.action) {
      const calls = turn.planAction(input.action);
      if (!calls)
        throw new DomainError('ACTION_NOT_ALLOWED', 'This action is not part of the conversation');
      return { pending: calls, rounds: state.rounds + 1, intent: null };
    }
    const text = input.text!;
    const rules = () => turn.plan(text);

    /** Plan with the rules; with nothing to run, reply with a fixed greeting or scope message. */
    const planWithRules = ({ intent, calls }: RulePlan = rules()): Partial<GraphState> => {
      const base = {
        intent,
        pending: calls,
        planner: 'rules' as const,
        rounds: state.rounds + 1,
      };
      if (calls.length > 0) return base;
      suggest(state.language);
      const preset = intent === 'greeting' ? messages.greeting : messages.outOfScope;
      return { ...base, presetAnswer: preset[state.language] };
    };

    // A simulated outage exercises the degraded path for every provider, including the mock.
    if (deps.simulateOutage === true && !state.degraded) {
      deps.emit({
        type: 'notice',
        kind: 'degraded',
        message: COMMON_MESSAGES.degraded[state.language],
      });
      return { ...planWithRules(), degraded: true, fallback: 'simulated_outage' };
    }
    if (useRules() || state.degraded) return planWithRules();

    // Real LLM planning with tool calling.
    try {
      const repair = state.results
        .filter((r) => !r.ok)
        .map((r) => `Tool ${r.name} failed: ${'message' in r ? r.message : ''}`);
      const user = repair.length
        ? `${text}\n\n[Previous tool errors — fix the arguments or ask for clarification]\n${repair.join('\n')}`
        : text;
      const result = await deps.provider.plan({
        system: turn.plannerPrompt(),
        history: input.history,
        user,
        tools: modelTools(domain.tools),
        signal: withTimeout(deps.llmTimeoutMs, deps.signal),
      });
      const planned = rules();
      const context: ClarificationContext = {
        known: [text, ...input.history.map((turn) => turn.content)].join('\n'),
        names: turn.names,
        canLookUp: plansLookup(planned.calls, isLookup),
      };
      const vetted = vetClarificationCalls(result.calls, context);
      // "Write me a poem" is not a request with a detail missing: asking for more would
      // suggest that this assistant can do it.
      if (
        planned.intent === 'out_of_scope' &&
        isOffTopicTask(normalizeText(text)) &&
        vetted.calls.every((c) => c.name === CLARIFY_TOOL)
      ) {
        vetted.dropped += vetted.calls.length;
        vetted.calls = [];
      }
      if (vetted.calls.length > 0) {
        return {
          pending: vetted.calls,
          planner: 'llm',
          usage: result.usage,
          rounds: state.rounds + 1,
          intent: null,
        };
      }

      // No tool will run, so nothing the model wrote is backed by data.
      const isGreeting = planned.intent === 'greeting';
      if (!isGreeting && vetted.dropped === 0 && isSafeClarification(result.text, context)) {
        return {
          pending: [],
          planner: 'llm',
          answeredBy: 'llm',
          presetAnswer: result.text.trim(),
          usage: result.usage,
          rounds: state.rounds + 1,
          intent: null,
        };
      }
      // For a greeting or an out-of-scope request, calling no tool was the right
      // plan and only the wording is replaced. Skipping a needed lookup or
      // inventing specifics is a planning failure and is recorded as one.
      const planWasRight =
        planned.calls.length === 0 &&
        vetted.dropped === 0 &&
        !introducesSpecifics(result.text, context);
      return {
        ...planWithRules(planned),
        usage: result.usage,
        ...(planWasRight ? { planner: 'llm' as const } : { fallback: 'ungrounded_plan' as const }),
      };
    } catch (error) {
      if (deps.signal?.aborted) throw error;
      const refusal = deps.paid?.refused();
      if (refusal) throw refusal;
      deps.emit({
        type: 'notice',
        kind: 'degraded',
        message: COMMON_MESSAGES.degraded[state.language],
      });
      return {
        ...planWithRules(),
        degraded: true,
        fallback: 'planner_error',
        errorKind: classifyProviderError(error).kind,
      };
    }
  };

  const execute = async (state: GraphState): Promise<Partial<GraphState>> => {
    const results: ToolResult[] = [];
    let count = state.toolCalls;
    for (const call of state.pending) {
      if (count >= deps.maxToolCalls) {
        deps.emit({
          type: 'notice',
          kind: 'limit',
          message: COMMON_MESSAGES.toolLimit[state.language],
        });
        break;
      }
      count += 1;
      const status = findTool(domain.tools, call.name)?.status;
      if (status && call.name !== CLARIFY_TOOL) deps.emit({ type: 'status', step: status });
      const result = await executeTool(call, domain, toolContext);
      results.push(result);
      if (result.ok) {
        result.entityIds.forEach((id) => knownIds.add(id));
        for (const card of result.cards) deps.emit({ type: 'card', card });
      }
      await deps.onToolResult?.(call, result);
    }
    return { results, toolCalls: count, pending: [] };
  };

  const afterExecute = (state: GraphState): 'plan' | 'check_evidence' => {
    // One repair round lets a real LLM fix invalid arguments; mock and UI actions never loop.
    const repairable = state.results.some((r) => !r.ok && domain.repairableErrors.has(r.errorCode));
    if (
      !useRules() &&
      !state.degraded &&
      !state.fallback &&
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
      r.ok && r.name === KNOWLEDGE_TOOL ? r.chunks : [],
    );
    return { evidence: selectEvidence(retrieved) };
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

    /** Send the sources of a finished reply. A passage that it does not cite is not a source. */
    const cite = (answer: string): Citation[] => {
      const used = citedIndexes(answer);
      const citations = toCitations(state.evidence ?? []).filter((c) => used.has(c.index));
      if (citations.length) deps.emit({ type: 'citations', citations });
      return citations;
    };

    const prefix =
      state.verdict?.kind === 'allow' && state.verdict.promptInjectionSuspected
        ? `${messages.injection[state.language]}\n\n`
        : '';
    if (state.presetAnswer) return { answer: streamPlain(prefix + state.presetAnswer), ttft };

    const question = input.text ?? '';
    const results = withoutRepairedFailures(state.results, domain.repairableErrors);
    const mayUseModel =
      !useRules() &&
      !state.degraded &&
      !results.every((r) => isTemplated(r.name) || !r.ok) &&
      hasGroundingForAnswer(results, state.evidence.length, isTemplated);

    if (!mayUseModel) {
      const answer = streamPlain(
        prefix + turn.compose(question, results, state.evidence, state.language),
      );
      return { answer, citations: cite(answer), ttft };
    }

    const filter = new CitationFilter(state.evidence.length);
    let answer = prefix;
    if (prefix) write(prefix);
    try {
      const toolSummary = results
        .filter((r) => r.ok && r.name !== KNOWLEDGE_TOOL)
        .map((r) => ({ tool: r.name, output: r.ok ? r.modelOutput : null }));
      const generator = deps.provider.stream({
        system: turn.answerPrompt(state.language),
        prompt: answerUserPrompt(question, toolSummary, state.evidence),
        visitorText: question,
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
      return { answer, citations: cite(answer), answeredBy: 'llm', usage: next.value, ttft };
    } catch (error) {
      if (deps.signal?.aborted) throw error;
      // A paid reply that broke off is shown as it is. Adding a second one would hide that.
      if (deps.paid && answer.slice(prefix.length).trim()) {
        deps.emit({
          type: 'notice',
          kind: 'degraded',
          message: COMMON_MESSAGES.incomplete[state.language],
        });
        return {
          answer,
          citations: cite(answer),
          answeredBy: 'llm',
          degraded: true,
          fallback: 'partial_answer',
          errorKind: classifyProviderError(error).kind,
          ttft,
        };
      }
      deps.emit({
        type: 'notice',
        kind: 'degraded',
        message: COMMON_MESSAGES.degraded[state.language],
      });
      const fallback = turn.compose(question, results, state.evidence, state.language);
      const separator = answer.trim() ? '\n\n' : '';
      const complete = answer + streamPlain(separator + fallback);
      return {
        answer: complete,
        citations: cite(complete),
        degraded: true,
        fallback: 'answer_error',
        errorKind: classifyProviderError(error).kind,
        ttft,
      };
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
  const { state, locale } = input;
  const turn = await deps.domain.beginTurn({ state, locale, now: deps.tools.now });
  const graph = buildAgentGraph(input, deps, turn);
  // recursionLimit bounds the plan↔execute loop even if routing logic regresses.
  const final = (await graph.invoke({}, { recursionLimit: 12, signal: deps.signal })) as GraphState;
  const knowledge = final.results.flatMap((r) => (r.ok && r.name === KNOWLEDGE_TOOL ? [r] : []));
  const language = final.language ?? input.locale;
  const intent =
    final.verdict?.kind === 'refuse'
      ? final.verdict.refusal.intent
      : (final.intent ?? turn.inferIntent(final.results, input.action));
  return {
    answer: final.answer ?? '',
    intent,
    nextState: turn.nextState(final.results, intent, language),
    results: final.results,
    citations: final.citations ?? [],
    degraded: final.degraded,
    execution: {
      planner: final.planner,
      answer: final.answeredBy ?? 'template',
      fallback: final.fallback,
      errorKind: final.errorKind,
      evidence: knowledge.length
        ? {
            retrieved: knowledge.reduce((n, r) => n + r.chunks.length, 0),
            accepted: final.evidence?.length ?? 0,
          }
        : null,
    },
    usage: final.usage,
    timeToFirstTokenMs: final.ttft ?? null,
    language,
  };
}
