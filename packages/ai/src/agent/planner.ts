import {
  normalizeText,
  type ChatAction,
  type ConversationState,
  type Locale,
  type SearchCriteria,
  type Understanding,
} from '@careguide/shared';
import type { ToolCall } from './tools.js';

let counter = 0;
const callId = () => `call_${Date.now().toString(36)}_${(counter++).toString(36)}`;

function call(name: string, args: unknown): ToolCall {
  return { id: callId(), name, args };
}

const CLARIFY = {
  vi: {
    search: 'Bạn muốn tìm bác sĩ chuyên khoa nào, hoặc ở khu vực nào?',
    searchSuggestions: [
      'Bác sĩ da liễu ở Cầu Giấy',
      'Bác sĩ nhi có lịch sáng thứ 7',
      'Phí khám dưới 400.000 đồng',
    ],
    whichProvider:
      'Bạn muốn đặt lịch với bác sĩ nào? Hãy chọn một bác sĩ trong danh sách hoặc cho tôi biết tên.',
    whichCompare:
      'Bạn muốn so sánh những bác sĩ nào? Hãy tìm kiếm trước, sau đó nói "so sánh hai bác sĩ đầu tiên".',
    bookingStart: 'Bạn muốn đặt lịch khám chuyên khoa nào? Tôi sẽ tìm bác sĩ có lịch trống.',
  },
  en: {
    search: 'Which specialty or area are you looking for?',
    searchSuggestions: [
      'Dermatologist in Cau Giay',
      'Paediatrician on Saturday morning',
      'Fee under 400,000 VND',
    ],
    whichProvider:
      'Which provider would you like to book? Pick one from the list or tell me their name.',
    whichCompare:
      'Which providers should I compare? Search first, then say "compare the first two".',
    bookingStart:
      'Which specialty would you like to book? I will look for providers with open slots.',
  },
} satisfies Record<Locale, Record<string, string | string[]>>;

function clarify(
  locale: Locale,
  key: keyof (typeof CLARIFY)['vi'],
  suggestions: string[] = [],
): ToolCall {
  return call('askClarification', { question: CLARIFY[locale][key] as string, suggestions });
}

function resolveProviderRefs(u: Understanding, state: ConversationState): string[] {
  const fromRefs = u.referencedResults
    .map((index) => state.lastProviderIds[index - 1])
    .filter((id): id is string => Boolean(id));
  return [...new Set([...u.providerNames, ...fromRefs])];
}

function mergeCriteria(previous: SearchCriteria | null, next: SearchCriteria): SearchCriteria {
  const merged: SearchCriteria = { ...(previous ?? {}), ...next };
  // A specific date replaces a weekday filter and vice versa.
  if (next.date) delete merged.weekday;
  if (next.weekday) delete merged.date;
  return merged;
}

/** Map a structured understanding to tool calls. Deterministic and unit-tested. */
const CLINIC_QUESTION = /\b(phong kham nao|cac phong kham|which clinics?|what clinics?|clinics)\b/;
const CLINIC_FILTER_KEYS = new Set(['district', 'weekday', 'language']);

/**
 * "Which clinics in Cầu Giấy open on Sunday?" asks about clinics, not doctors:
 * when the only filters are district / weekend day / language, search clinics.
 */
function clinicSearchCall(criteria: SearchCriteria, rawText: string): ToolCall | null {
  if (!CLINIC_QUESTION.test(normalizeText(rawText))) return null;
  const keys = Object.keys(criteria);
  if (keys.some((k) => !CLINIC_FILTER_KEYS.has(k))) return null;
  if (criteria.weekday !== undefined && criteria.weekday < 6) return null;
  return call('searchClinics', {
    ...(criteria.district ? { district: criteria.district } : {}),
    ...(criteria.weekday === 6
      ? { openOn: 'sat' }
      : criteria.weekday === 7
        ? { openOn: 'sun' }
        : {}),
    ...(criteria.language ? { language: criteria.language } : {}),
  });
}

export function planFromUnderstanding(
  u: Understanding,
  state: ConversationState,
  rawText: string,
): ToolCall[] {
  const locale = u.language;
  const providers = resolveProviderRefs(u, state);

  switch (u.intent) {
    case 'provider_search': {
      const clinicSearch = clinicSearchCall(u.criteria, rawText);
      if (clinicSearch) return [clinicSearch];
      if (Object.keys(u.criteria).length === 0 && providers.length === 0)
        return [clarify(locale, 'search', CLARIFY[locale].searchSuggestions)];
      if (providers.length > 0 && Object.keys(u.criteria).length === 0)
        return [call('getProviderDetails', { providerId: providers[0] })];
      return [call('searchProviders', u.criteria)];
    }
    case 'refine_search':
      return [call('searchProviders', mergeCriteria(state.lastCriteria, u.criteria))];
    case 'provider_details':
      return providers[0]
        ? [call('getProviderDetails', { providerId: providers[0] })]
        : [clarify(locale, 'whichProvider')];
    case 'compare_providers': {
      const ids =
        providers.length >= 2
          ? providers
          : state.lastProviderIds.slice(0, Math.max(2, providers.length));
      return ids.length >= 2
        ? [call('compareProviders', { providerIds: ids.slice(0, 4) })]
        : [clarify(locale, 'whichCompare')];
    }
    case 'availability':
    case 'book_appointment': {
      if (providers[0]) {
        return [
          call('getAvailableSlots', {
            providerId: providers[0],
            date: u.criteria.date,
            timeOfDay: u.criteria.timeOfDay,
          }),
        ];
      }
      if (Object.keys(u.criteria).length > 0)
        return [call('searchProviders', mergeCriteria(null, u.criteria))];
      return state.lastProviderIds.length > 0
        ? [clarify(locale, 'whichProvider')]
        : [clarify(locale, 'bookingStart', CLARIFY[locale].searchSuggestions)];
    }
    case 'knowledge_question':
      return [
        call('searchKnowledgeBase', {
          query: u.knowledgeQuery ?? rawText,
          ...(u.knowledgeFilter?.clinicSlug ? { clinicSlug: u.knowledgeFilter.clinicSlug } : {}),
          ...(u.knowledgeFilter?.language ? { language: u.knowledgeFilter.language } : {}),
        }),
      ];
    case 'list_appointments':
      return [call('getAppointments', { scope: 'upcoming', purpose: 'view' })];
    case 'cancel_appointment': {
      const code = /\bCG-[A-Z0-9]{6}\b/.exec(rawText.toUpperCase());
      return code
        ? [call('prepareCancellation', { referenceCode: code[0] })]
        : [call('getAppointments', { scope: 'upcoming', purpose: 'cancel' })];
    }
    case 'reschedule_appointment':
      return [call('getAppointments', { scope: 'upcoming', purpose: 'reschedule' })];
    case 'greeting':
    case 'out_of_scope':
    case 'medical_advice':
    case 'emergency':
      return [];
  }
}

/** UI button clicks map straight to tools; no language understanding involved. */
export function planFromAction(action: ChatAction): ToolCall[] {
  switch (action.type) {
    case 'show_slots':
      return [
        call('getAvailableSlots', {
          providerId: action.providerId,
          ...(action.date ? { date: action.date } : {}),
        }),
      ];
    case 'select_slot':
      return [call('prepareAppointment', { slotId: action.slotId })];
    case 'compare':
      return [call('compareProviders', { providerIds: action.providerIds })];
  }
}

/** True when the text names a CareGuide reference code. */
export function hasReferenceCode(text: string): boolean {
  return /\bCG-[A-Z0-9]{6}\b/.test(normalizeText(text).toUpperCase());
}
