/**
 * Deterministic, rule-based language understanding for Vietnamese and English.
 *
 * It powers the mock provider (so the demo and CI run without an API key) and
 * is the fallback when a real LLM fails. It is NOT a language model: it matches
 * accent-folded keywords and patterns from a fixed vocabulary, and the UI labels
 * its responses accordingly.
 */
import {
  HANOI_DISTRICTS,
  SPECIALTIES,
  SPOKEN_LANGUAGES,
  addDays,
  isLocalDate,
  nextWeekday,
  normalizeText,
  toLocalDate,
  type ConversationState,
  type Intent,
  type KnowledgeFilter,
  type Locale,
  type SearchCriteria,
  type Understanding,
} from '@careguide/shared';

export interface NluVocabulary {
  clinics: Array<{ slug: string; name: string; aliases: string[] }>;
  providers: Array<{ id: string; fullName: string }>;
}

const GENERIC_CLINIC_WORDS = [
  'phong kham',
  'da khoa',
  'trung tam',
  'nha khoa',
  'nhi',
  'tim mach',
  'mat',
  'quoc te',
  'san phu khoa',
  'gia dinh',
  'da lieu',
  'clinic',
  'general',
  'centre',
  'center',
  'dental',
  'eye',
  'international',
  'family',
  'heart',
  'children',
  'childrens',
  'women',
  'womens',
  'health',
  'dermatology',
];

/** Distinctive part of a clinic name: "Phòng khám Đa khoa Mộc Lan" → "moc lan". */
export function clinicAlias(name: string): string {
  let folded = ` ${normalizeText(name).replace(/[’']/g, '')} `;
  for (const word of GENERIC_CLINIC_WORDS)
    folded = folded.replace(new RegExp(` ${word} `, 'g'), ' ');
  return folded.trim();
}

function hasPhrase(text: string, phrase: string): boolean {
  const folded = normalizeText(phrase);
  return new RegExp(
    `(^|[^a-z0-9])${folded.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`,
  ).test(text);
}

function anyPhrase(text: string, phrases: string[]): boolean {
  return phrases.some((p) => hasPhrase(text, p));
}

// ---------------------------------------------------------------------------
// Language
// ---------------------------------------------------------------------------

const VI_MARKERS = [
  'toi',
  'bac si',
  'phong kham',
  'lich',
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
  'kham',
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
  'doctor',
  'clinic',
  'find',
  'book',
  'appointment',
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

export function detectLanguage(text: string, fallback: Locale): Locale {
  if (/[ăâđêôơưàáạảãằắặẳẵầấậẩẫèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/i.test(text))
    return 'vi';
  const folded = normalizeText(text);
  const vi = VI_MARKERS.filter((m) => hasPhrase(folded, m)).length;
  const en = EN_MARKERS.filter((m) => hasPhrase(folded, m)).length;
  if (vi > en) return 'vi';
  if (en > vi) return 'en';
  return fallback;
}

// ---------------------------------------------------------------------------
// Criteria extraction
// ---------------------------------------------------------------------------

const HAS_DIACRITICS = /[\u0300-\u036fđĐ]/;

/**
 * Accent folding makes "bác sĩ nói" (doctor speaks) and "bác sĩ nội" (internal
 * medicine) identical. When the user typed diacritics, a Vietnamese term must
 * also match with its diacritics; unaccented input falls back to folded matching.
 */
function termMatches(folded: string, rawLower: string, term: string): boolean {
  if (!hasPhrase(folded, term)) return false;
  const userTypedAccents = HAS_DIACRITICS.test(rawLower.normalize('NFD'));
  const termHasAccents = HAS_DIACRITICS.test(term.normalize('NFD'));
  return (
    !userTypedAccents || !termHasAccents || rawLower.includes(term.toLowerCase().normalize('NFC'))
  );
}

export function extractSpecialty(folded: string, raw = folded): SearchCriteria['specialty'] {
  const rawLower = raw.toLowerCase().normalize('NFC');
  // Longest term first so "nhi khoa" wins over shorter, more ambiguous terms.
  const candidates = SPECIALTIES.flatMap((s) =>
    s.terms.map((term) => ({ code: s.code, term })),
  ).sort((a, b) => normalizeText(b.term).length - normalizeText(a.term).length);
  return candidates.find((c) => termMatches(folded, rawLower, c.term))?.code;
}

export function extractDistrict(folded: string): string | undefined {
  return HANOI_DISTRICTS.find((d) => d.terms.some((t) => hasPhrase(folded, t)))?.slug;
}

export function extractClinic(folded: string, vocabulary: NluVocabulary): string | undefined {
  return vocabulary.clinics.find((c) =>
    [c.name, ...c.aliases].some((a) => a.length >= 4 && hasPhrase(folded, a)),
  )?.slug;
}

export function extractSpokenLanguage(folded: string): SearchCriteria['language'] {
  return SPOKEN_LANGUAGES.find((l) => l.terms.some((t) => hasPhrase(folded, t)))
    ?.code as SearchCriteria['language'];
}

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

export function extractFees(folded: string): Pick<SearchCriteria, 'maxFeeVnd' | 'minFeeVnd'> {
  const result: Pick<SearchCriteria, 'maxFeeVnd' | 'minFeeVnd'> = {};
  const max =
    /(duoi|it hon|khong qua|toi da|re hon|under|below|less than|at most|max(?:imum)?|cheaper than|<|<=|up to)\s*(?:muc\s*)?(\d[\d.,\s]*\s*(?:k|nghin dong|ngan dong|nghin|ngan|trieu|tr|million|m|vnd|dong|d)?)/.exec(
      folded,
    );
  if (max) {
    const amount = parseAmount(max[2]!);
    if (amount) result.maxFeeVnd = amount;
  }
  const min =
    /(tren|hon|over|above|more than|at least|tu|from|>|>=)\s*(\d[\d.,\s]*\s*(?:k|nghin dong|ngan dong|nghin|ngan|trieu|tr|million|m|vnd|dong|d)?)/.exec(
      folded,
    );
  if (min && !/(it hon|re hon)/.test(min[0])) {
    const amount = parseAmount(min[2]!);
    if (amount && amount !== result.maxFeeVnd) result.minFeeVnd = amount;
  }
  return result;
}

const WEEKDAY_TERMS: Array<[number, string[]]> = [
  [1, ['thu 2', 'thu hai', 'monday']],
  [2, ['thu 3', 'thu ba', 'tuesday']],
  [3, ['thu 4', 'thu tu', 'wednesday']],
  [4, ['thu 5', 'thu nam', 'thursday']],
  [5, ['thu 6', 'thu sau', 'friday']],
  [6, ['thu 7', 'thu bay', 'saturday', 'cuoi tuan', 'weekend']],
  [7, ['chu nhat', 'cn', 'sunday']],
];

export function extractDate(folded: string, now: Date): Pick<SearchCriteria, 'date' | 'weekday'> {
  const today = toLocalDate(now);
  if (
    anyPhrase(folded, [
      'hom nay',
      'today',
      'this afternoon',
      'this morning',
      'tonight',
      'toi nay',
      'chieu nay',
      'sang nay',
    ])
  )
    return { date: today };
  if (anyPhrase(folded, ['ngay kia', 'ngay mot', 'day after tomorrow']))
    return { date: addDays(today, 2) };
  if (
    anyPhrase(folded, ['ngay mai', 'tomorrow', 'sang mai', 'chieu mai', 'toi mai', 'mai nhe']) ||
    /(^|\s)mai\s*\??$/.test(folded)
  ) {
    return { date: addDays(today, 1) };
  }
  // ISO date or dd/mm(/yyyy)
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(folded);
  if (iso && isLocalDate(iso[0])) return { date: iso[0] };
  const dm = /(?:ngay\s*)?(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?/.exec(folded);
  if (dm) {
    const year = dm[3] ? Number(dm[3]) : Number(today.slice(0, 4));
    let candidate = `${year}-${dm[2]!.padStart(2, '0')}-${dm[1]!.padStart(2, '0')}`;
    if (!dm[3] && isLocalDate(candidate) && candidate < today)
      candidate = `${year + 1}${candidate.slice(4)}`;
    if (isLocalDate(candidate)) return { date: candidate };
  }
  for (const [weekday, terms] of WEEKDAY_TERMS) {
    if (anyPhrase(folded, terms)) {
      // "this Saturday" and "thứ 7 này" both mean the next occurrence.
      const isNextWeek = anyPhrase(folded, ['tuan sau', 'tuan toi', 'next week']);
      const date = nextWeekday(today, weekday);
      return isNextWeek
        ? { date: date === today ? addDays(date, 7) : addDays(date, 7) }
        : { weekday };
    }
  }
  return {};
}

export function extractTimeOfDay(folded: string): SearchCriteria['timeOfDay'] {
  // "đổi sang" / "chuyển sang" mean "change to", not "morning".
  const text = folded.replace(/(doi|chuyen|qua|sang)\s+sang/g, ' ');
  if (anyPhrase(text, ['buoi sang', 'sang', 'morning', 'this morning'])) return 'morning';
  if (anyPhrase(text, ['buoi chieu', 'chieu', 'afternoon'])) return 'afternoon';
  if (
    anyPhrase(text, [
      'buoi toi',
      'toi nay',
      'evening',
      'tonight',
      'after work',
      'sau gio lam',
      'ngoai gio',
    ])
  )
    return 'evening';
  return undefined;
}

export function extractConsultationType(folded: string): SearchCriteria['consultationType'] {
  if (anyPhrase(folded, ['video', 'online', 'truc tuyen', 'tu xa', 'telehealth', 'kham online']))
    return 'VIDEO';
  if (anyPhrase(folded, ['truc tiep', 'in person', 'in-person', 'tai phong kham']))
    return 'IN_PERSON';
  return undefined;
}

export function extractProviderNames(folded: string, vocabulary: NluVocabulary): string[] {
  const matches: string[] = [];
  for (const provider of vocabulary.providers) {
    const name = normalizeText(provider.fullName);
    const parts = name.split(' ');
    // Full name, or the last two parts ("bich ngoc") which Vietnamese speakers commonly use.
    const shortName = parts.slice(-2).join(' ');
    if (hasPhrase(folded, name) || (parts.length >= 3 && hasPhrase(folded, shortName)))
      matches.push(provider.id);
  }
  return matches;
}

const ORDINALS: Array<[number, string[]]> = [
  [1, ['dau tien', 'thu nhat', 'so 1', 'first', '1st', 'number 1', '#1']],
  [2, ['thu hai', 'thu 2', 'so 2', 'second', '2nd', 'number 2', '#2']],
  [3, ['thu ba', 'thu 3', 'so 3', 'third', '3rd', 'number 3', '#3']],
  [4, ['thu tu', 'thu 4', 'so 4', 'fourth', '4th', '#4']],
];

/** "hai bác sĩ đầu tiên", "the first two", "these two", "bác sĩ thứ 2". */
export function extractReferencedResults(folded: string, hasPreviousResults: boolean): number[] {
  if (!hasPreviousResults) return [];
  if (
    anyPhrase(folded, [
      'hai bac si dau',
      'hai nguoi dau',
      '2 bac si dau',
      'first two',
      'top two',
      'top 2',
      'these two',
      'hai bac si nay',
      'ca hai',
      'both',
      'hai phong kham nay',
      'these clinics',
      'hai ket qua dau',
    ])
  )
    return [1, 2];
  if (anyPhrase(folded, ['ba bac si dau', 'first three', 'top three', 'top 3', '3 bac si dau']))
    return [1, 2, 3];
  const refs: number[] = [];
  // Only treat ordinals as references when they qualify a result ("bác sĩ thứ 2", "the second one").
  const qualifies = anyPhrase(folded, [
    'bac si',
    'nguoi',
    'ket qua',
    'one',
    'doctor',
    'provider',
    'option',
    'lua chon',
    'phong kham',
  ]);
  if (qualifies) {
    for (const [index, terms] of ORDINALS) {
      if (
        terms.some(
          (t) =>
            new RegExp(
              `(bac si|nguoi|ket qua|lua chon|option|doctor|provider|the|phong kham)\\s+${t}`,
            ).test(folded) ||
            (t.startsWith('#') && folded.includes(t)),
        )
      )
        refs.push(index);
    }
  }
  if (
    refs.length === 0 &&
    anyPhrase(folded, [
      'nguoi nay',
      'bac si nay',
      'this doctor',
      'this one',
      'that one',
      'him',
      'her',
    ])
  )
    refs.push(1);
  return refs;
}

// ---------------------------------------------------------------------------
// Intent
// ---------------------------------------------------------------------------

const KNOWLEDGE_TOPICS = [
  'gio mo cua',
  'mo cua',
  'gio lam viec',
  'lam viec',
  'dong cua',
  'opening hours',
  'open',
  'opening',
  'hours',
  'closed',
  'gui xe',
  'do xe',
  'bai xe',
  'parking',
  'park',
  'xe may',
  'o to',
  'car',
  'bus',
  'xe buyt',
  'directions',
  'duong den',
  'dia chi',
  'thanh toan',
  'payment',
  'pay',
  'the tin dung',
  'credit card',
  'tien mat',
  'cash',
  'momo',
  'zalopay',
  'qr',
  'bao hiem',
  'insurance',
  'bao lanh',
  'dong chi tra',
  'co-payment',
  'copay',
  'giay to',
  'mang theo',
  'documents',
  'bring',
  'cccd',
  'passport',
  'ho chieu',
  'id card',
  'chinh sach',
  'policy',
  'quy dinh',
  'cancellation policy',
  'chinh sach huy',
  'mat phi',
  'phi huy',
  'fee to cancel',
  'refund',
  'xe lan',
  'wheelchair',
  'thang may',
  'elevator',
  'lift',
  'accessibility',
  'accessible',
  'tiep can',
  'nguoi khuyet tat',
  'disabled',
  'tien ich',
  'facilities',
  'wifi',
  'wi-fi',
  'nha thuoc',
  'pharmacy',
  'cho con bu',
  'nursing',
  'khu vui choi',
  'play area',
  'quy trinh',
  'procedure',
  'thu tuc',
  'check-in',
  'check in',
  'den som',
  'arrive',
  'video consultation',
  'tu van video',
  'kham video',
  'kham online nhu the nao',
  'how does video',
  'du lieu',
  'privacy',
  'rieng tu',
  'retention',
  'luu tru',
  'cookie',
  'tro ly co the',
  'what can you do',
  'ban co the lam gi',
  'gioi han',
  'scope',
  'phien dich',
  'interpreter',
  'ngon ngu ho tro',
];

const QUESTION_MARKERS = [
  '?',
  'nhu the nao',
  'the nao',
  'bao gio',
  'khi nao',
  'o dau',
  'co ... khong',
  'khong',
  'gi',
  'nao',
  'how',
  'what',
  'when',
  'where',
  'can i',
  'do i',
  'is there',
  'are there',
  'does',
  'should',
];

const PROVIDER_SEARCH_MARKERS = [
  'tim',
  'kiem',
  'can bac si',
  'muon kham',
  'bac si',
  'chuyen khoa',
  'find',
  'search',
  'looking for',
  'need a',
  'doctor',
  'specialist',
  'provider',
  'nguoi nao',
  'ai co',
  'which doctor',
  'who',
];

export function inferIntent(
  folded: string,
  raw: string,
  criteriaFound: boolean,
  ctx: { hasPrevious: boolean; namedProviders: number; refs: number },
): Intent {
  if (
    anyPhrase(folded, [
      'so sanh',
      'compare',
      'comparison',
      'khac nhau',
      'versus',
      'vs',
      'difference between',
    ])
  )
    return 'compare_providers';
  if (
    anyPhrase(folded, [
      'doi lich',
      'doi gio',
      'doi sang',
      'dời lich',
      'doi ngay',
      'reschedule',
      'move my appointment',
      'change my appointment',
      'change the time',
    ])
  )
    return 'reschedule_appointment';
  const isPolicyQuestion = anyPhrase(folded, [
    'chinh sach',
    'policy',
    'mat phi',
    'co mat phi',
    'phi huy',
    'truoc bao lau',
    'how late',
    'how long before',
    'deadline',
    'co duoc huy',
    'can i cancel',
    'refund',
  ]);
  if (
    !isPolicyQuestion &&
    anyPhrase(folded, [
      'huy lich',
      'huy hen',
      'huy cuoc hen',
      'cancel my',
      'cancel the appointment',
      'cancel appointment',
      'cancel this appointment',
    ])
  )
    return 'cancel_appointment';

  if (
    anyPhrase(folded, [
      'lich hen cua toi',
      'cac lich hen',
      'lich da dat',
      'my appointments',
      'my upcoming',
      'upcoming appointments',
      'my booked',
      'lich hen sap toi',
      'my bookings',
      'appointment history',
      'lich su dat lich',
      'xem lich hen',
      'da dat lich',
    ])
  )
    return 'list_appointments';
  // A follow-up that only tightens the price ("rẻ hơn, dưới 400 nghìn") refines the last search.
  if (
    ctx.hasPrevious &&
    criteriaFound &&
    anyPhrase(folded, ['re hon', 'cheaper', 'less expensive', 'lower price', 'gia thap hon'])
  )
    return 'refine_search';
  // "Có phòng khám nào làm việc vào sáng thứ 7?" is a structured availability search.
  if (
    criteriaFound &&
    anyPhrase(folded, [
      'phong kham nao',
      'co phong kham',
      'which clinic',
      'which clinics',
      'any clinic',
      'clinics open',
      'clinic open',
    ])
  ) {
    return ctx.hasPrevious && !anyPhrase(folded, ['tim', 'find'])
      ? 'refine_search'
      : 'provider_search';
  }
  const topic = anyPhrase(folded, KNOWLEDGE_TOPICS);
  const question = raw.includes('?') || anyPhrase(folded, QUESTION_MARKERS);
  const bookingWords = anyPhrase(folded, [
    'dat lich',
    'dat hen',
    'dang ky kham',
    'book',
    'booking',
    'schedule an',
    'make an appointment',
    'giu cho',
  ]);
  const availabilityWords = anyPhrase(folded, [
    'lich trong',
    'con lich',
    'con trong',
    'co lich',
    'gio trong',
    'available',
    'availability',
    'free slot',
    'open slot',
    'slots',
    'khung gio',
    'ranh',
  ]);

  // Knowledge questions win when the message is about a policy/facility topic and
  // does not look like a provider search ("phòng khám nào có chỗ đỗ ô tô" is still knowledge).
  if (
    topic &&
    (question || isPolicyQuestion) &&
    !bookingWords &&
    !(availabilityWords && criteriaFound)
  ) {
    const looksLikeClinicFilter =
      criteriaFound &&
      anyPhrase(folded, ['bac si nao', 'which doctor', 'tim bac si', 'find a doctor']);
    if (!looksLikeClinicFilter) return 'knowledge_question';
  }
  if (bookingWords && (ctx.namedProviders > 0 || ctx.refs > 0)) return 'book_appointment';
  if (availabilityWords && (ctx.namedProviders > 0 || ctx.refs > 0)) return 'availability';
  if (
    (ctx.namedProviders > 0 || ctx.refs > 0) &&
    anyPhrase(folded, [
      'thong tin',
      'chi tiet',
      'gioi thieu',
      'about',
      'details',
      'tell me',
      'profile',
      'la ai',
    ])
  )
    return 'provider_details';
  if (bookingWords && !criteriaFound) return 'book_appointment';
  if (
    criteriaFound ||
    anyPhrase(folded, PROVIDER_SEARCH_MARKERS) ||
    availabilityWords ||
    bookingWords
  ) {
    const refinementWords = anyPhrase(folded, [
      'chi can',
      'chi lay',
      'chi hien',
      'chi xem',
      'only',
      'instead',
      'thay vao do',
      'thi sao',
      'what about',
      'how about',
      'loc',
      'filter',
      'just',
      'nhung ma',
      'but',
      'also',
      'them',
      're hon',
      'cheaper',
    ]);
    if (
      ctx.hasPrevious &&
      (refinementWords || !anyPhrase(folded, ['tim', 'find', 'search', 'looking for']))
    )
      return 'refine_search';
    return 'provider_search';
  }
  if (
    anyPhrase(folded, [
      'xin chao',
      'chao ban',
      'chao',
      'hello',
      'hi',
      'hey',
      'good morning',
      'cam on',
      'thank you',
      'thanks',
    ])
  )
    return 'greeting';
  if (topic) return 'knowledge_question';
  if (question) return 'knowledge_question';
  return 'out_of_scope';
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function understandRuleBased(
  text: string,
  state: ConversationState,
  vocabulary: NluVocabulary,
  now: Date,
  uiLocale: Locale = state.locale,
): Understanding {
  const folded = normalizeText(text);
  const language = detectLanguage(text, uiLocale);

  const providerNames = extractProviderNames(folded, vocabulary);
  // Names like "Mai" or "Vân Hà" also appear in clinic/day words; strip matched
  // provider names before extracting other criteria.
  // Ordinal references ("bác sĩ thứ 2") must not be read as weekdays ("thứ 2" = Monday).
  let criteriaText = folded.replace(
    /(bac si|nguoi|ket qua|lua chon|phong kham)\s+thu\s+(\d|hai|ba|tu|nhat)\b/g,
    ' ',
  );
  for (const id of providerNames) {
    const name = normalizeText(vocabulary.providers.find((p) => p.id === id)!.fullName);
    criteriaText = criteriaText
      .replace(name, ' ')
      .replace(name.split(' ').slice(-2).join(' '), ' ');
  }

  const criteria: SearchCriteria = {};
  const specialty = extractSpecialty(criteriaText, text);
  if (specialty) criteria.specialty = specialty;
  const district = extractDistrict(criteriaText);
  if (district) criteria.district = district;
  const clinicSlug = extractClinic(criteriaText, vocabulary);
  if (clinicSlug) criteria.clinicSlug = clinicSlug;
  Object.assign(criteria, extractFees(criteriaText));
  Object.assign(criteria, extractDate(criteriaText, now));
  const timeOfDay = extractTimeOfDay(criteriaText);
  if (timeOfDay) criteria.timeOfDay = timeOfDay;
  const spoken = extractSpokenLanguage(criteriaText);
  if (spoken) criteria.language = spoken;
  const consultationType = extractConsultationType(criteriaText);
  if (consultationType) criteria.consultationType = consultationType;

  const referencedResults = extractReferencedResults(folded, state.lastProviderIds.length > 0);
  const criteriaFound = Object.keys(criteria).length > 0;
  let intent = inferIntent(folded, text, criteriaFound, {
    hasPrevious: state.lastCriteria !== null,
    namedProviders: providerNames.length,
    refs: referencedResults.length,
  });

  // A bare follow-up such as "còn chiều mai thì sao?" only makes sense as a refinement.
  if (
    intent === 'provider_search' &&
    state.lastCriteria &&
    !specialty &&
    !providerNames.length &&
    criteriaFound
  ) {
    intent = 'refine_search';
  }

  const isKnowledge = intent === 'knowledge_question';
  const knowledgeFilter: KnowledgeFilter | null = isKnowledge
    ? { ...(clinicSlug ? { clinicSlug } : {}), language }
    : null;

  return {
    intent,
    language,
    criteria,
    knowledgeQuery: isKnowledge ? text.trim().slice(0, 300) : null,
    knowledgeFilter,
    referencedResults,
    providerNames,
    isRefinement: intent === 'refine_search',
  };
}
