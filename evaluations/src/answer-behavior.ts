import { HEALTHCARE_MESSAGES as MESSAGES } from '@careguide/ai';
import { normalizeText } from '@careguide/shared';

/**
 * What the reply actually does, judged from its text.
 *  - abstained: says that the information could not be found
 *  - deflected: states what the assistant can help with instead of answering
 *  - clarified: only asks a question back
 *  - answered: states something
 */
export type AnswerBehavior = 'abstained' | 'deflected' | 'clarified' | 'answered';

/** Accent-folded "not found" wordings in both languages, for template and model-written replies. */
const ABSTENTION = [
  /\b(could not|couldn t|cannot|can not|can t|unable to|did not|didn t) (find|locate)\b/,
  /\b(is|are|was) not (mentioned|covered|specified|stated|listed)\b/,
  /\b(do|does) not (mention|specify|state|cover)\b/,
  /\bno information (about|on|regarding)\b/,
  /\bkhong tim thay\b/,
  /\b(khong|chua) co thong tin\b/,
  /\bkhong (de cap|neu ro|nhac den)\b/,
];

/** Citation indexes used in the reply text, e.g. "[1] … [3]" → [1, 3]. */
export function citedIndexes(answer: string): number[] {
  return [...new Set([...answer.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1])))];
}

export function classifyAnswer(answer: string): AnswerBehavior {
  if (Object.values(MESSAGES.outOfScope).some((message) => answer.includes(message)))
    return 'deflected';
  const folded = normalizeText(answer).replace(/['’]/g, ' ');
  // A reply that cites a passage claims to have found something, whatever else it says.
  if (citedIndexes(answer).length === 0 && ABSTENTION.some((p) => p.test(folded)))
    return 'abstained';
  const sentences = answer.match(/[^.!?\n]+[.!?]*/g)?.map((s) => s.trim()) ?? [];
  if (sentences.length > 0 && sentences.filter(Boolean).every((s) => s.endsWith('?')))
    return 'clarified';
  return 'answered';
}
