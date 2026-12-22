import type { ChatTurn, LlmProvider, PlannedCall, Usage } from './provider.js';

/** One planner reply: free text, tool calls, or an error to throw. */
export type ScriptedPlan =
  { text?: string; calls?: Array<{ name: string; args: unknown }> } | Error;

/**
 * Deterministic stand-in for a real language model, for tests only.
 *
 * Unlike MockProvider it reports `isMock: false`, so the graph takes exactly
 * the code paths of a live provider (LLM planning, repair, streamed answers,
 * failure handling) without any network call. It cannot be selected through
 * configuration.
 */
export class ScriptedProvider implements LlmProvider {
  readonly name = 'scripted' as const;
  readonly model = 'scripted-test-double';
  readonly isMock = false;
  readonly planRequests: Array<{ user: string; history: ChatTurn[] }> = [];
  readonly answerRequests: string[] = [];

  constructor(
    private readonly script: {
      /** Consumed one per planning call; the last entry repeats. */
      plans: ScriptedPlan[] | ((user: string) => ScriptedPlan);
      answer?: string | Error | ((prompt: string) => string | Error);
    },
  ) {}

  async plan(input: { user: string; history: ChatTurn[] }) {
    const { plans } = this.script;
    const step =
      typeof plans === 'function'
        ? plans(input.user)
        : plans[Math.min(this.planRequests.length, plans.length - 1)]!;
    this.planRequests.push({ user: input.user, history: input.history });
    if (step instanceof Error) throw step;
    const calls: PlannedCall[] = (step.calls ?? []).map((c, i) => ({ id: `call_${i}`, ...c }));
    const usage: Usage = { inputTokens: 100, outputTokens: 10 };
    return { calls, text: step.text ?? '', usage };
  }

  async *stream(input: { prompt: string }): AsyncGenerator<string, Usage> {
    this.answerRequests.push(input.prompt);
    const { answer = 'Scripted answer.' } = this.script;
    const text = typeof answer === 'function' ? answer(input.prompt) : answer;
    if (text instanceof Error) throw text;
    for (const piece of text.match(/\S+\s*/g) ?? []) yield piece;
    return { inputTokens: 200, outputTokens: 20 };
  }
}
