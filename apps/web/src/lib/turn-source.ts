import type { ResponseMeta } from '@careguide/shared';

/**
 * What produced a reply:
 *  - llm: a language model planned the turn and wrote the answer
 *  - mixed: a model did one of the two; rules, a button or a template did the other
 *  - rules: rules planned it and a template answered (mock mode)
 *  - action: a button click, answered by a template
 *  - guard: a safety rule answered before anything else ran
 *  - fallback: a model was configured, but its output was not (fully) used
 *  - unknown: an older record that does not say
 */
export type TurnSource = 'llm' | 'mixed' | 'rules' | 'action' | 'guard' | 'fallback' | 'unknown';

export function turnSource(meta: Partial<ResponseMeta>): TurnSource {
  const { execution } = meta;
  if (!execution) {
    // Written before the execution was recorded; the model name alone proves nothing.
    if (meta.degraded) return 'fallback';
    return meta.mock ? 'rules' : 'unknown';
  }
  if (execution.fallback) return 'fallback';
  if (execution.planner === 'guard') return 'guard';
  const { planner, answer } = execution;
  if (planner === 'llm' && answer === 'llm') return 'llm';
  if (planner === 'llm' || answer === 'llm') return 'mixed';
  return planner === 'action' ? 'action' : 'rules';
}
