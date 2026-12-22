/**
 * What may be shown when the language model writes text without evidence.
 *
 * A planner that calls no tool has seen no clinic data, so any fact in its text
 * is invented. The policy is fail-closed: such text is shown only when it is
 * purely a question back to the user. Everything else is replaced by a tool
 * call from the rule-based planner or by a fixed message.
 */
import { normalizeText } from '@careguide/shared';
import type { NluVocabulary } from './nlu.js';
import type { ToolCall, ToolResult } from './tools.js';

const MAX_CLARIFICATION_CHARS = 240;

/** Words that state something about a clinic, provider or appointment (accent-folded). */
const CLAIM_TERMS = [
  'free',
  'open',
  'opens',
  'close',
  'closes',
  'closed',
  'available',
  'offer',
  'offers',
  'accept',
  'accepts',
  'accepted',
  'provides',
  'includes',
  'included',
  'covers',
  'covered',
  'located',
  'costs',
  'charges',
  'has',
  'there is',
  'there are',
  'we have',
  'booked',
  'confirmed',
  'cancelled',
  'canceled',
  'rescheduled',
  'did you know',
  'mien phi',
  'mo cua',
  'dong cua',
  'con trong',
  'con lich',
  'chap nhan',
  'da dat',
  'da huy',
  'da doi',
  'da xac nhan',
  'nam o',
  'co san',
  'ban co biet',
];

/** Complete sentences that may precede a question. They carry no information. */
const COURTESY =
  /^(sure|of course|certainly|absolutely|okay|ok|great|thanks|thank you|hello|hi|hi there|happy to help|i can help( you)?( with that)?|vang|vang a|da|da vang|duoc a|duoc chu|xin chao|chao ban|cam on ban|toi co the giup( ban)?)$/;

function containsPhrase(folded: string, phrase: string): boolean {
  return ` ${folded.replace(/[^a-z0-9]+/g, ' ')} `.includes(` ${phrase} `);
}

export interface ClarificationContext {
  /** Text the user has already seen or written: their message and the recent history. */
  known: string;
  vocabulary: NluVocabulary;
}

/** True when `text` contains a number or a clinic/provider name the user has not seen. */
export function introducesSpecifics(
  text: string,
  { known, vocabulary }: ClarificationContext,
): boolean {
  const folded = normalizeText(text);
  const knownFolded = normalizeText(known);
  const knownNumbers = new Set(knownFolded.match(/\d+/g) ?? []);
  if ((folded.match(/\d+/g) ?? []).some((n) => !knownNumbers.has(n))) return true;
  return [
    ...vocabulary.clinics.flatMap((c) => [c.name, ...c.aliases]).filter((a) => a.length >= 4),
    ...vocabulary.providers.map((p) => p.fullName),
  ]
    .map((name) =>
      normalizeText(name)
        .replace(/[^a-z0-9]+/g, ' ')
        .trim(),
    )
    .some((name) => name && containsPhrase(folded, name) && !containsPhrase(knownFolded, name));
}

/** The same, plus wording that states something about a clinic, provider or appointment. */
function introducesFacts(text: string, context: ClarificationContext): boolean {
  if (introducesSpecifics(text, context)) return true;
  const folded = normalizeText(text);
  const knownFolded = normalizeText(context.known);
  // "When are you available?" asks about the user, not the clinic.
  const aboutClinic = folded.replace(/\bare you (usually |generally )?(available|free)\b/g, ' ');
  return CLAIM_TERMS.some(
    (term) => containsPhrase(aboutClinic, term) && !containsPhrase(knownFolded, term),
  );
}

/** A short question back to the user that states no facts. */
export function isSafeClarification(text: string, context: ClarificationContext): boolean {
  const trimmed = text.trim();
  if (!trimmed.endsWith('?') || trimmed.length > MAX_CLARIFICATION_CHARS) return false;
  const sentences = trimmed.match(/[^.!?\n]+[.!?]*/g)?.map((s) => s.trim()) ?? [];
  const onlyQuestions = sentences.filter(Boolean).every(
    (s) =>
      s.endsWith('?') ||
      COURTESY.test(
        normalizeText(s)
          .replace(/[^a-z ]+/g, ' ')
          .trim(),
      ),
  );
  return onlyQuestions && !introducesFacts(trimmed, context);
}

/**
 * Vet askClarification calls: its question is free model text too. Unsafe
 * questions are dropped, as are suggestion chips that state facts.
 */
export function vetClarificationCalls(
  calls: ToolCall[],
  context: ClarificationContext,
): { calls: ToolCall[]; dropped: number } {
  const kept: ToolCall[] = [];
  let dropped = 0;
  for (const call of calls) {
    if (call.name !== 'askClarification') {
      kept.push(call);
      continue;
    }
    const args = (call.args ?? {}) as { question?: unknown; suggestions?: unknown };
    if (typeof args.question !== 'string') {
      kept.push(call); // Schema validation reports malformed arguments.
      continue;
    }
    if (!isSafeClarification(args.question, context)) {
      dropped += 1;
      continue;
    }
    const suggestions = Array.isArray(args.suggestions)
      ? args.suggestions.filter((s) => typeof s !== 'string' || !introducesFacts(s, context))
      : undefined;
    kept.push({ ...call, args: { ...args, ...(suggestions ? { suggestions } : {}) } });
  }
  return { calls: kept, dropped };
}

/**
 * The model may write the final answer only from verified data: at least one
 * read tool succeeded and, if the knowledge base was searched, at least one
 * passage passed the evidence gate. Otherwise the reply is a template, which
 * states missing evidence explicitly.
 */
export function hasGroundingForAnswer(
  results: ToolResult[],
  acceptedEvidence: number,
  templatedTools: ReadonlySet<string>,
): boolean {
  const searchedKnowledge = results.some((r) => r.name === 'searchKnowledgeBase');
  if (searchedKnowledge) return acceptedEvidence > 0;
  return results.some((r) => r.ok && !templatedTools.has(r.name));
}

/** Errors a model can fix by planning again. */
export const REPAIRABLE_ERRORS = new Set([
  'INVALID_TOOL_INPUT',
  'UNKNOWN_TOOL',
  'UNKNOWN_PROVIDER_REFERENCE',
]);

/** Hide a failed first attempt from the reply once a later call succeeded. */
export function withoutRepairedFailures(results: ToolResult[]): ToolResult[] {
  return results.filter(
    (r, i) =>
      r.ok ||
      !REPAIRABLE_ERRORS.has(r.errorCode) ||
      !results.slice(i + 1).some((later) => later.ok),
  );
}
