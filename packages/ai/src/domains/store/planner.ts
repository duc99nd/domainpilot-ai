import { normalizeText, type Locale } from '@careguide/shared';
import type { RulePlan } from '../../agent/domain.js';
import { isOffTopicTask } from '../../agent/safety.js';
import { anyPhrase } from '../../agent/text-match.js';
import { toolCall as call } from '../../agent/tool-runtime.js';

const GREETING = ['xin chao', 'chao', 'hello', 'hi', 'hey', 'cam on', 'thank you', 'thanks'];

/** Words that also reveal the language of a message to a shop. */
export const LANGUAGE_MARKERS = {
  vi: ['hang', 'don hang', 'tai nghe', 'giao', 'tra', 'mua', 'gia'],
  en: ['order', 'return', 'headphones', 'headset', 'shipping', 'do you', 'price'],
} as const;

/** Rule-based planning, used by the mock provider and when a language model fails. */
export function planWithRules(text: string, language: Locale): RulePlan {
  const folded = normalizeText(text);
  if (isOffTopicTask(folded)) return { intent: 'out_of_scope', calls: [] };
  if (anyPhrase(folded, GREETING) && folded.split(' ').length <= 4)
    return { intent: 'greeting', calls: [] };
  return {
    intent: 'knowledge_question',
    calls: [call('searchKnowledgeBase', { query: text.trim().slice(0, 300), language })],
  };
}
