import { normalizeText, type Locale } from '@careguide/shared';

/** Phrase matching on accent-folded text, shared by the guard and the rule-based planners. */

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function hasPhrase(folded: string, phrase: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${escape(normalizeText(phrase))}([^a-z0-9]|$)`).test(folded);
}

export function anyPhrase(folded: string, phrases: readonly string[]): boolean {
  return phrases.some((p) => hasPhrase(folded, p));
}

const HAS_DIACRITICS = /[\u0300-\u036fđĐ]/;

/**
 * Accent folding makes "bác sĩ nói" (doctor speaks) and "bác sĩ nội" (internal
 * medicine) identical. When the user typed diacritics, a Vietnamese term must
 * also match with its diacritics; unaccented input falls back to folded matching.
 */
export function termMatches(folded: string, raw: string, term: string): boolean {
  if (!hasPhrase(folded, term)) return false;
  const rawLower = raw.toLowerCase().normalize('NFC');
  const userTypedAccents = HAS_DIACRITICS.test(rawLower.normalize('NFD'));
  const termHasAccents = HAS_DIACRITICS.test(term.normalize('NFD'));
  return (
    !userTypedAccents || !termHasAccents || rawLower.includes(term.toLowerCase().normalize('NFC'))
  );
}

const marks = (word: string) =>
  [...word.normalize('NFD').matchAll(/[\u0300-\u036fđ]/g)]
    .map((m) => m[0])
    .sort()
    .join('');

/**
 * Word by word: each word the user typed must be unaccented or carry the accents of the
 * term. "khong thở được" still means "không thở được", while "từ từ" is not "tự tử".
 * Marks are compared without their position, because "hoà" and "hòa" are both in use.
 */
export function saysPhrase(text: string, phrase: string): boolean {
  const words = (value: string) =>
    value
      .toLowerCase()
      .normalize('NFC')
      .replace(/['’]/g, ' ')
      .split(/[^\p{L}\p{M}\p{N}]+/u)
      .filter(Boolean)
      .map((word) => ({ folded: normalizeText(word), marks: marks(word) }));
  const said = words(text);
  const wanted = words(phrase);
  return said.some((_, start) =>
    wanted.every((word, i) => {
      const actual = said[start + i];
      return actual?.folded === word.folded && (actual.marks === '' || actual.marks === word.marks);
    }),
  );
}

const VI_MARKERS = [
  'toi',
  'khong',
  'nao',
  'cho',
  'giup',
  'muon',
  'gio',
  'ngay',
  'thu',
  'sang',
  'chieu',
  'duoi',
  'nhu the nao',
  'bao nhieu',
  'co',
  'gi',
  'cua',
  'hay',
  'nhe',
  'dat',
  'huy',
];
const EN_MARKERS = [
  'the',
  'what',
  'which',
  'find',
  'can',
  'is',
  'are',
  'please',
  'show',
  'compare',
  'my',
  'tomorrow',
  'available',
  'need',
  'should',
  'how',
  'where',
  'cancel',
];

/** `extra` holds words of a domain that are typical of one language. */
export function detectLanguage(
  text: string,
  fallback: Locale,
  extra: Record<Locale, readonly string[]>,
): Locale {
  if (/[ăâđêôơưàáạảãằắặẳẵầấậẩẫèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/i.test(text))
    return 'vi';
  const folded = normalizeText(text);
  const count = (markers: readonly string[]) => markers.filter((m) => hasPhrase(folded, m)).length;
  const vi = count(VI_MARKERS) + count(extra.vi);
  const en = count(EN_MARKERS) + count(extra.en);
  if (vi > en) return 'vi';
  if (en > vi) return 'en';
  return fallback;
}

const UNIT = '(?:k|nghin dong|ngan dong|nghin|ngan|trieu|tr|million|m|vnd|dong|d)?';
const AMOUNT =
  /(\d{1,3}(?:[.,\s]\d{3})+|\d+(?:[.,]\d+)?)\s*(k|nghin|ngan|ngan dong|nghin dong|tr|trieu|million|m|vnd|d|dong)?\b/;

/** Parse "500.000đ", "500k", "1,2 triệu", "1.5 million" into VND. */
export function parseAmount(raw: string): number | undefined {
  const match = AMOUNT.exec(raw);
  if (!match) return undefined;
  const unit = match[2] ?? '';
  let digits = match[1]!;
  const isGrouped = /^\d{1,3}([.,\s]\d{3})+$/.test(digits);
  digits = isGrouped ? digits.replace(/[.,\s]/g, '') : digits.replace(',', '.');
  let value = Number(digits);
  if (!Number.isFinite(value)) return undefined;
  if (['k', 'nghin', 'ngan', 'ngan dong', 'nghin dong'].includes(unit)) value *= 1_000;
  else if (['tr', 'trieu', 'million', 'm'].includes(unit)) value *= 1_000_000;
  else if (value < 10_000) return undefined; // bare small numbers are not prices
  return Math.round(value);
}

const MAX_WORDS =
  'duoi|it hon|khong qua|khong hon|khong nhieu hon|khong vuot qua|toi da|re hon|under|below|less than|at most|' +
  'no more than|not more than|not over|not above|no higher than|max(?:imum)?|cheaper than|<=|<|up to';
const MIN_WORDS =
  'khong duoi|khong it hon|toi thieu|tren|hon|over|above|more than|at least|no less than|not less than|not under|' +
  'not below|minimum|tu|from|>=|>';

/**
 * Price limits in folded text. A negated comparison means the opposite limit: "no
 * more than 500k" is a maximum, so each phrase is matched as a whole and the side
 * that starts with a negation is tried first.
 */
export function extractPriceRange(folded: string): { max?: number; min?: number } {
  const find = (words: string, not?: string) => {
    const match = new RegExp(
      `(?:^|[^a-z0-9])(${words})\\s*(?:muc\\s*)?(\\d[\\d.,\\s]*\\s*${UNIT})`,
    ).exec(not ? folded.replace(new RegExp(`(${not})(?=\\s*(?:muc\\s*)?\\d)`, 'g'), '#') : folded);
    return match ? parseAmount(match[2]!) : undefined;
  };
  const max = find(
    MAX_WORDS,
    'khong duoi|khong it hon|no less than|not less than|not under|not below',
  );
  const min = find(
    MIN_WORDS,
    'it hon|khong hon|khong nhieu hon|re hon|no more than|not more than|not over|not above',
  );
  return {
    ...(max === undefined ? {} : { max }),
    ...(min === undefined || min === max ? {} : { min }),
  };
}
