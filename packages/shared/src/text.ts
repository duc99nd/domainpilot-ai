/**
 * Text normalization shared by ingestion, keyword search and the rule-based NLU.
 *
 * Vietnamese is written with combining diacritics ("Cầu Giấy"), but users often
 * type without them ("cau giay") or mix precomposed and decomposed forms. We fold
 * every string to the same accent-free, lowercase representation on both the
 * write path (search_text columns) and the query path, so matching is
 * accent-insensitive without depending on the Postgres `unaccent` extension.
 */

const COMBINING_MARKS = /[\u0300-\u036f]/g;

export function normalizeText(input: string): string {
  return input
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.,:/-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Canonical NFC form for display and storage of original text. */
export function toNfc(input: string): string {
  return input.normalize('NFC');
}

/** Words that carry no retrieval signal in either language. */
const STOPWORDS = new Set([
  // Vietnamese (accent-folded)
  'toi',
  'muon',
  'cho',
  'giup',
  'la',
  'cua',
  'va',
  'co',
  'khong',
  'nao',
  'gi',
  'the',
  'thi',
  'nhung',
  'cac',
  'mot',
  'duoc',
  'o',
  'tai',
  've',
  'voi',
  'can',
  'hay',
  'nhe',
  'a',
  'oi',
  'minh',
  'ban',
  'xin',
  'hoi',
  'biet',
  'lam',
  'sao',
  'nhu',
  'de',
  'neu',
  'khi',
  'bao',
  'nhieu',
  // English
  'the',
  'a',
  'an',
  'is',
  'are',
  'what',
  'which',
  'how',
  'do',
  'does',
  'i',
  'my',
  'me',
  'to',
  'of',
  'for',
  'in',
  'on',
  'at',
  'and',
  'or',
  'can',
  'should',
  'please',
  'with',
  'there',
  'any',
  'you',
  'your',
  'it',
  'be',
  'about',
  'tell',
]);

export function tokenize(input: string): string[] {
  return normalizeText(input)
    .split(/[\s.,:/-]+/)
    .filter((token) => token.length > 0 && !STOPWORDS.has(token));
}

/** True when the accent-folded haystack contains the accent-folded needle. */
export function includesFolded(haystack: string, needle: string): boolean {
  return normalizeText(haystack).includes(normalizeText(needle));
}

/** Build a URL-safe slug from Vietnamese or English text. */
export function slugify(input: string): string {
  return normalizeText(input)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Rough token estimate (≈4 chars per token) used for budgeting, not billing. */
export function estimateTokens(input: string): number {
  return Math.ceil(input.length / 4);
}
