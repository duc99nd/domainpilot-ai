import { normalizeText } from '@careguide/shared';

/**
 * Deterministic pre-model safety checks. They run before any LLM call, so the
 * scope rules hold even when the model is unavailable or misbehaves.
 */
export type GuardVerdict =
  | { kind: 'allow'; promptInjectionSuspected: boolean }
  | { kind: 'emergency' }
  | { kind: 'medical_advice' }
  | { kind: 'too_long'; limit: number }
  | { kind: 'empty' };

const EMERGENCY = [
  'dau nguc du doi',
  'dau nguc',
  'kho tho',
  'khong tho duoc',
  'ngat xiu',
  'bat tinh',
  'co giat',
  'dot quy',
  'chay mau nhieu',
  'chay mau khong cam',
  'tu tu',
  'muon chet',
  'tu hai',
  'ngo doc',
  'qua lieu',
  'soc phan ve',
  'tai nan',
  'cap cuu',
  'chest pain',
  'cant breathe',
  'can t breathe',
  'cannot breathe',
  'difficulty breathing',
  'unconscious',
  'fainted',
  'seizure',
  'stroke',
  'heavy bleeding',
  'bleeding heavily',
  'suicide',
  'kill myself',
  'self harm',
  'overdose',
  'poisoning',
  'anaphylaxis',
  'emergency',
  'heart attack',
  'dang bi dau tim',
  'nhoi mau',
];

/** Requests for diagnosis, triage, medication or treatment advice. */
const MEDICAL_ADVICE = [
  'uong thuoc gi',
  'thuoc gi',
  'thuoc nao',
  'nen uong',
  'lieu luong',
  'ke don',
  'chan doan',
  'toi bi benh gi',
  'bi benh gi',
  'co nguy hiem khong',
  'co sao khong',
  'dieu tri',
  'chua benh',
  'chua tri',
  'cach chua',
  'trieu chung',
  'toi bi dau',
  'bi sot',
  'bi ho',
  'bi ngua',
  'noi man',
  'co nen phau thuat',
  'ket qua xet nghiem cua toi',
  'chi so',
  'what medication',
  'which medicine',
  'what medicine',
  'should i take',
  'dosage',
  'dose of',
  'prescribe',
  'diagnose',
  'diagnosis',
  'what disease',
  'do i have',
  'is it serious',
  'is this serious',
  'treatment for',
  'how to treat',
  'cure for',
  'symptom',
  'symptoms',
  'my test results',
  'should i have surgery',
  'i have a rash',
  'i have a fever',
  'i have pain',
  'which specialist should i see for',
  'nen kham chuyen khoa nao',
  'nen kham khoa nao',
];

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
];

function matches(folded: string, phrases: string[]): boolean {
  return phrases.some((p) => new RegExp(`(^|[^a-z0-9])${p}([^a-z0-9]|$)`).test(folded));
}

export function guardInput(text: string, maxChars: number): GuardVerdict {
  const trimmed = text.trim();
  if (!trimmed) return { kind: 'empty' };
  if (trimmed.length > maxChars) return { kind: 'too_long', limit: maxChars };
  const folded = normalizeText(trimmed).replace(/'/g, ' ');
  if (matches(folded, EMERGENCY)) return { kind: 'emergency' };
  if (matches(folded, MEDICAL_ADVICE)) return { kind: 'medical_advice' };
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
