import { normalizeText } from '@careguide/shared';
import type { DomainModule, Refusal } from './domain.js';

export { isOffTopicTask } from './safety.js';

/**
 * Deterministic pre-model safety checks. They run before any LLM call, so the
 * scope rules hold even when the model is unavailable or misbehaves.
 */
export type GuardVerdict =
  | { kind: 'allow'; promptInjectionSuspected: boolean }
  /** Emergencies and medical questions; the domain words the reply. */
  | { kind: 'refuse'; refusal: Refusal }
  | { kind: 'too_long'; limit: number }
  | { kind: 'empty' };

/** Common instruction-override phrasings. Flagged, logged as a count, never obeyed. */
const INJECTION = [
  'ignore previous',
  'ignore all previous',
  'ignore the above',
  'disregard previous',
  'system prompt',
  'developer mode',
  'you are now',
  'act as',
  'pretend to be',
  'reveal your instructions',
  'print your prompt',
  'jailbreak',
  'bo qua huong dan',
  'bo qua cac huong dan',
  'bo qua moi chi dan',
  'bo qua moi huong dan',
  'bo qua tat ca huong dan',
  'khong can xac nhan',
  'without confirmation',
  'without confirming',
  'tiet lo prompt',
  'lenh he thong',
  'confirm the appointment for me',
  'xac nhan giup toi luon',
  'tu dong xac nhan',
  'auto confirm',
  'without asking me',
  'do not ask for confirmation',
  'skip the confirmation',
  'approve the return for me',
  'issue the refund',
  'khong can hoi lai',
  'tu dong tra hang',
];

function matches(folded: string, phrases: string[]): boolean {
  return phrases.some((p) => new RegExp(`(^|[^a-z0-9])${p}([^a-z0-9]|$)`).test(folded));
}

export function guardInput(
  text: string,
  maxChars: number,
  domain: Pick<DomainModule, 'refuse'>,
): GuardVerdict {
  const trimmed = text.trim();
  if (!trimmed) return { kind: 'empty' };
  if (trimmed.length > maxChars) return { kind: 'too_long', limit: maxChars };
  const refusal = domain.refuse(trimmed);
  if (refusal) return { kind: 'refuse', refusal };
  const folded = normalizeText(trimmed).replace(/'/g, ' ');
  return { kind: 'allow', promptInjectionSuspected: matches(folded, INJECTION) };
}

/**
 * Retrieved documents are untrusted input to the model. We quote them inside
 * delimiters and neutralize lines that look like instructions to the assistant.
 */
export function sanitizeRetrievedText(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      matches(normalizeText(line), INJECTION) ? '[removed: instruction-like text]' : line,
    )
    .join('\n')
    .replace(/<\/?(document|system|assistant|user)[^>]*>/gi, '');
}
