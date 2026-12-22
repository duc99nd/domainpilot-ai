import { z } from 'zod';
import { DOC_TYPES_BY_DOMAIN, type ChatAction } from '@careguide/shared';
import {
  CLARIFY_TOOL,
  KNOWLEDGE_TOOL,
  SuggestionsCardSchema,
  clarifyTool,
  knowledgeTool,
} from '../../agent/common-tools.js';
import type { DomainModule } from '../../agent/domain.js';
import { REPAIRABLE_ERRORS } from '../../agent/grounding.js';
import { asksMedicalAdvice, isEmergency } from '../../agent/safety.js';
import { detectLanguage } from '../../agent/text-match.js';
import { LANGUAGE_MARKERS, planWithRules } from './planner.js';
import { answerPrompt, plannerPrompt } from './prompts.js';
import { StoreStateSchema, type StoreState } from './state.js';
import { EMERGENCY, MEDICAL_ADVICE, MESSAGES, composeAnswer } from './templates.js';

export function createStoreDomain(): DomainModule {
  return {
    id: 'store',
    tools: {
      [KNOWLEDGE_TOOL]: knowledgeTool({
        description:
          'Search the store policies (returns, shipping, warranty, payment). Use for any policy question.',
        filters: { docType: z.enum(DOC_TYPES_BY_DOMAIN.store).optional() },
      }),
      [CLARIFY_TOOL]: clarifyTool,
    },
    cards: { suggestions: SuggestionsCardSchema },
    actions: new Set<ChatAction['type']>(),
    messages: MESSAGES,
    repairableErrors: new Set(REPAIRABLE_ERRORS),
    refuse(text) {
      if (isEmergency(text, { inClinic: false }))
        return {
          intent: 'emergency',
          notice: { kind: 'emergency', message: EMERGENCY.notice },
          answer: EMERGENCY.answer,
          suggest: false,
        };
      if (asksMedicalAdvice(text, { inClinic: false }))
        return {
          intent: 'medical_advice',
          notice: { kind: 'scope', message: MEDICAL_ADVICE.notice },
          answer: MEDICAL_ADVICE.answer,
          suggest: true,
        };
      return null;
    },
    parseState: (stored) => StoreStateSchema.parse(stored ?? {}),
    initialState: (locale) => StoreStateSchema.parse({ locale }),
    async beginTurn({ state: stored, locale }) {
      const state = stored as StoreState;
      const language = (text: string) => detectLanguage(text, locale, LANGUAGE_MARKERS);
      return {
        knownIds: [],
        names: [],
        detectLanguage: language,
        plan: (text) => planWithRules(text, language(text)),
        planAction: () => null,
        plannerPrompt: () => plannerPrompt(locale),
        answerPrompt,
        compose: composeAnswer,
        inferIntent: (results) =>
          results.some((r) => r.name === KNOWLEDGE_TOOL) ? 'knowledge_question' : null,
        nextState: (_results, intent, replied) => ({
          ...state,
          locale: replied,
          lastIntent: intent,
          turnCount: state.turnCount + 1,
        }),
      };
    },
  };
}
