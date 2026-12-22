import { z } from 'zod';
import type { Database } from '@careguide/database';
import {
  AppointmentViewSchema,
  ClinicSummarySchema,
  ComparisonSchema,
  ConfirmationSummarySchema,
  ConversationStateSchema,
  ProviderDetailsSchema,
  ProviderSummarySchema,
  SearchCriteriaSchema,
  SlotViewSchema,
  type ChatAction,
  type ConversationState,
  type Intent,
} from '@careguide/shared';
import { SuggestionsCardSchema } from '../../agent/common-tools.js';
import type { DomainModule, DomainState, ToolResult } from '../../agent/domain.js';
import { REPAIRABLE_ERRORS } from '../../agent/grounding.js';
import { asksMedicalAdvice, isEmergency } from '../../agent/safety.js';
import { detectLanguage } from '../../agent/text-match.js';
import { LANGUAGE_MARKERS, clinicAlias, understandRuleBased, type NluVocabulary } from './nlu.js';
import { planFromAction, planFromUnderstanding } from './planner.js';
import { answerSystemPrompt, plannerSystemPrompt } from './prompts.js';
import { MESSAGES, composeTemplateAnswer } from './templates.js';
import { createHealthcareTools, type HealthcareServices } from './tools.js';

const CARDS = {
  providers: z.object({
    criteria: SearchCriteriaSchema,
    total: z.number().int(),
    items: z.array(ProviderSummarySchema),
  }),
  provider: ProviderDetailsSchema,
  clinics: z.object({ filter: z.unknown(), items: z.array(ClinicSummarySchema) }),
  slots: z.object({
    provider: ProviderDetailsSchema,
    date: z.string().nullable(),
    timeOfDay: z.string().nullable(),
    slots: z.array(SlotViewSchema),
    dates: z.array(z.unknown()),
    rescheduleAppointmentId: z.string().nullable(),
  }),
  comparison: ComparisonSchema,
  appointments: z.object({
    scope: z.string(),
    purpose: z.string(),
    items: z.array(AppointmentViewSchema),
  }),
  confirmation: ConfirmationSummarySchema,
  suggestions: SuggestionsCardSchema,
};

export function createHealthcareDomain({
  db,
  ...services
}: HealthcareServices & { db: Database }): DomainModule {
  const vocabulary = cachedVocabulary(db);
  return {
    id: 'healthcare',
    tools: createHealthcareTools(services, vocabulary),
    cards: CARDS,
    actions: new Set<ChatAction['type']>(['show_slots', 'select_slot', 'compare']),
    messages: MESSAGES,
    repairableErrors: new Set([
      ...REPAIRABLE_ERRORS,
      'UNKNOWN_PROVIDER_REFERENCE',
      'UNKNOWN_CLINIC',
    ]),
    refuse(text) {
      if (isEmergency(text, { inClinic: true }))
        return {
          intent: 'emergency',
          notice: { kind: 'emergency', message: MESSAGES.notices.emergency },
          answer: MESSAGES.emergency,
          suggest: false,
        };
      if (asksMedicalAdvice(text, { inClinic: true }))
        return {
          intent: 'medical_advice',
          notice: { kind: 'scope', message: MESSAGES.notices.medicalAdvice },
          answer: MESSAGES.medicalAdvice,
          suggest: true,
        };
      return null;
    },
    parseState: (stored) => ConversationStateSchema.parse(stored ?? {}),
    initialState: (locale) => ConversationStateSchema.parse({ locale }),
    async beginTurn({ state: stored, now, locale }) {
      const state = stored as ConversationState;
      const words = await vocabulary();
      return {
        knownIds: state.lastProviderIds,
        names: [
          ...words.clinics.flatMap((c) => [c.name, ...c.aliases]).filter((n) => n.length >= 4),
          ...words.providers.map((p) => p.fullName),
        ],
        detectLanguage: (text) => detectLanguage(text, locale, LANGUAGE_MARKERS),
        plan(text) {
          const understanding = understandRuleBased(text, state, words, now, locale);
          return {
            intent: understanding.intent,
            calls: planFromUnderstanding(understanding, state, text),
          };
        },
        planAction: planFromAction,
        plannerPrompt: () => plannerSystemPrompt(state, now, locale, words.clinics),
        answerPrompt: answerSystemPrompt,
        compose: composeTemplateAnswer,
        inferIntent,
        nextState: (results, intent, language) => nextState(state, results, intent, language),
      };
    },
  };
}

/** Clinic and provider names change only with a new seed. A failed load is tried again. */
function cachedVocabulary(db: Database): () => Promise<NluVocabulary> {
  let cached: Promise<NluVocabulary> | null = null;
  const load = async (): Promise<NluVocabulary> => {
    const [clinics, providers] = await Promise.all([
      db.clinic.findMany({ select: { slug: true, name: true }, orderBy: { slug: 'asc' } }),
      db.provider.findMany({ select: { id: true, fullName: true } }),
    ]);
    return {
      clinics: clinics.map((c) => ({
        slug: c.slug,
        name: c.name,
        aliases: [clinicAlias(c.name), c.slug.replace(/-/g, ' ')],
      })),
      providers,
    };
  };
  return () =>
    (cached ??= load().catch((error: unknown) => {
      cached = null;
      throw error;
    }));
}

const INTENT_OF_ACTION: Partial<Record<ChatAction['type'], Intent>> = {
  select_slot: 'book_appointment',
  show_slots: 'availability',
  compare: 'compare_providers',
};

/** The most specific tool of a turn decides its label. */
const INTENT_OF_TOOL: ReadonlyArray<[string, Intent]> = [
  ['prepareAppointment', 'book_appointment'],
  ['prepareCancellation', 'cancel_appointment'],
  ['compareProviders', 'compare_providers'],
  ['searchKnowledgeBase', 'knowledge_question'],
  ['getAvailableSlots', 'availability'],
  ['getAppointments', 'list_appointments'],
  ['getProviderDetails', 'provider_details'],
  ['searchProviders', 'provider_search'],
  ['searchClinics', 'provider_search'],
];

function inferIntent(results: ToolResult[], action?: ChatAction): Intent | null {
  if (action) return INTENT_OF_ACTION[action.type] ?? null;
  return INTENT_OF_TOOL.find(([tool]) => results.some((r) => r.name === tool))?.[1] ?? null;
}

function nextState(
  state: ConversationState,
  results: ToolResult[],
  intent: Intent | null,
  locale: ConversationState['locale'],
): DomainState {
  const next: ConversationState = {
    ...state,
    locale,
    lastIntent: intent,
    turnCount: state.turnCount + 1,
  };
  const search = [...results].reverse().find((r) => r.ok && r.name === 'searchProviders');
  if (search?.ok) {
    const criteria = SearchCriteriaSchema.safeParse((search.raw as { criteria: unknown }).criteria);
    next.lastCriteria = criteria.success ? criteria.data : null;
    next.lastProviderIds = search.entityIds.slice(0, 20);
  } else {
    const compared = results.find((r) => r.ok && r.name === 'compareProviders');
    if (compared?.ok) next.lastProviderIds = compared.entityIds;
  }
  return ConversationStateSchema.parse(next);
}
