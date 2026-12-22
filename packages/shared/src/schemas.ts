import { z } from 'zod';
import { AiTurnMetaSchema, ChatAiSchema } from './ai-access.js';
import { OrderReferenceSchema, ProductIdSchema } from './store.js';
import { isLocalDate, isLocalTime } from './time.js';

/**
 * Contracts shared by the API, the agent, the web app and the evaluations.
 * Every boundary (HTTP input, LLM structured output, tool input/output,
 * persisted conversation state) is validated with these schemas.
 */

export const LocaleSchema = z.enum(['vi', 'en']);
export type Locale = z.infer<typeof LocaleSchema>;

/**
 * Assistant domains shipped with this repository. A domain is trusted, first-party
 * code registered at build time; it is never loaded from user input. This id only
 * selects a demo experience: it is not a tenant and grants no permission.
 */
export const DOMAIN_IDS = ['healthcare', 'store'] as const;
export const DomainIdSchema = z.enum(DOMAIN_IDS);
export type DomainId = z.infer<typeof DomainIdSchema>;

export const SPECIALTY_CODES = [
  'dermatology',
  'pediatrics',
  'cardiology',
  'ent',
  'dentistry',
  'ophthalmology',
  'obstetrics-gynecology',
  'internal-medicine',
] as const;
export const SpecialtyCodeSchema = z.enum(SPECIALTY_CODES);
export type SpecialtyCode = z.infer<typeof SpecialtyCodeSchema>;

export const ConsultationTypeSchema = z.enum(['IN_PERSON', 'VIDEO']);
export type ConsultationType = z.infer<typeof ConsultationTypeSchema>;

export const TimeOfDaySchema = z.enum(['morning', 'afternoon', 'evening']);

export const SpokenLanguageSchema = z.enum(['vi', 'en', 'fr', 'ja', 'ko', 'zh']);
export type SpokenLanguage = z.infer<typeof SpokenLanguageSchema>;

export const LocalDateSchema = z.string().refine(isLocalDate, 'Expected YYYY-MM-DD');
export const LocalTimeSchema = z.string().refine(isLocalTime, 'Expected HH:mm');

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export const SearchCriteriaSchema = z
  .object({
    specialty: SpecialtyCodeSchema.optional(),
    city: z.string().max(60).optional(),
    /** District slug, e.g. "cau-giay". */
    district: z.string().max(60).optional(),
    clinicSlug: z.string().max(80).optional(),
    /** Free-text name fragment for a provider or clinic. */
    nameQuery: z.string().max(80).optional(),
    minFeeVnd: z.number().int().min(0).max(50_000_000).optional(),
    maxFeeVnd: z.number().int().min(0).max(50_000_000).optional(),
    /** A specific local date with availability. */
    date: LocalDateSchema.optional(),
    /** ISO weekday 1-7 with availability in the next 14 days. */
    weekday: z.number().int().min(1).max(7).optional(),
    timeOfDay: TimeOfDaySchema.optional(),
    language: SpokenLanguageSchema.optional(),
    consultationType: ConsultationTypeSchema.optional(),
  })
  .strict();
export type SearchCriteria = z.infer<typeof SearchCriteriaSchema>;

export const PaginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(100).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(12),
});

export const SlotViewSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  localDate: z.string(),
  localTime: z.string(),
  consultationType: ConsultationTypeSchema,
});
export type SlotView = z.infer<typeof SlotViewSchema>;

export const ClinicSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  address: z.string(),
  city: z.string(),
  district: z.string(),
  districtSlug: z.string(),
  languages: z.array(z.string()),
  openingHours: z.record(z.string(), z.tuple([z.string(), z.string()]).nullable()),
  paymentMethods: z.array(z.string()),
  amenities: z.array(z.string()),
  acceptsDemoInsurance: z.boolean(),
  phone: z.string(),
});
export type ClinicSummary = z.infer<typeof ClinicSummarySchema>;

export const ProviderSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  fullName: z.string(),
  title: z.string(),
  specialty: z.object({ code: SpecialtyCodeSchema, nameVi: z.string(), nameEn: z.string() }),
  clinic: z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    district: z.string(),
    districtSlug: z.string(),
    city: z.string(),
    address: z.string(),
  }),
  languages: z.array(z.string()),
  consultationTypes: z.array(ConsultationTypeSchema),
  consultationFeeVnd: z.number().int(),
  yearsInPractice: z.number().int(),
  avatarHue: z.number().int(),
  /** Earliest matching slots (bounded), respecting date/time filters. */
  nextSlots: z.array(SlotViewSchema),
  availableSlotCount: z.number().int(),
});
export type ProviderSummary = z.infer<typeof ProviderSummarySchema>;

export const ProviderDetailsSchema = ProviderSummarySchema.extend({
  bioVi: z.string(),
  bioEn: z.string(),
  clinicDetails: ClinicSummarySchema,
  services: z.array(
    z.object({
      code: z.string(),
      nameVi: z.string(),
      nameEn: z.string(),
      priceVnd: z.number().int(),
      durationMin: z.number().int(),
    }),
  ),
});
export type ProviderDetails = z.infer<typeof ProviderDetailsSchema>;

export const SearchResultSchema = z.object({
  criteria: SearchCriteriaSchema,
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
  items: z.array(ProviderSummarySchema),
});
export type SearchResult = z.infer<typeof SearchResultSchema>;

// ---------------------------------------------------------------------------
// Appointments and confirmations
// ---------------------------------------------------------------------------

export const AppointmentStatusSchema = z.enum(['CONFIRMED', 'CANCELLED', 'RESCHEDULED']);

export const AppointmentViewSchema = z.object({
  id: z.string(),
  referenceCode: z.string(),
  status: AppointmentStatusSchema,
  patientName: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  localDate: z.string(),
  localTime: z.string(),
  consultationType: ConsultationTypeSchema,
  provider: z.object({ id: z.string(), slug: z.string(), fullName: z.string(), title: z.string() }),
  specialty: z.object({ code: SpecialtyCodeSchema, nameVi: z.string(), nameEn: z.string() }),
  clinic: z.object({ id: z.string(), name: z.string(), address: z.string() }),
  consultationFeeVnd: z.number().int(),
  createdAt: z.string(),
  cancelledAt: z.string().nullable(),
  rescheduledToId: z.string().nullable(),
});
export type AppointmentView = z.infer<typeof AppointmentViewSchema>;

/** Actions on appointments. Other domains confirm through their own schema and endpoint. */
export const PendingActionKindSchema = z.enum(['BOOK', 'CANCEL', 'RESCHEDULE']);
export type PendingActionKind = z.infer<typeof PendingActionKindSchema>;

/** What the user sees on a confirmation card. Built from database rows only. */
export const ConfirmationSummarySchema = z.object({
  kind: PendingActionKindSchema,
  /** Opaque, single-use token. Only its hash is stored server-side. */
  token: z.string(),
  expiresAt: z.string(),
  provider: z.object({ id: z.string(), fullName: z.string(), title: z.string() }),
  specialty: z.object({ nameVi: z.string(), nameEn: z.string() }),
  clinic: z.object({ name: z.string(), address: z.string() }),
  slot: SlotViewSchema,
  /** For RESCHEDULE: the slot being released. */
  previousSlot: SlotViewSchema.nullable(),
  appointmentId: z.string().nullable(),
  referenceCode: z.string().nullable(),
  consultationFeeVnd: z.number().int(),
  patientName: z.string().nullable(),
});
export type ConfirmationSummary = z.infer<typeof ConfirmationSummarySchema>;

export const PatientNameSchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[\p{L}\p{M}' .-]+$/u, 'Letters, spaces, apostrophes, dots and hyphens only');

export const PrepareBookingInputSchema = z.object({
  slotId: z.string().min(1).max(80),
  conversationId: z.string().uuid().optional(),
});

export const PrepareRescheduleInputSchema = z.object({
  appointmentId: z.string().uuid(),
  newSlotId: z.string().min(1).max(80),
  conversationId: z.string().uuid().optional(),
});

export const PrepareCancelInputSchema = z.object({
  appointmentId: z.string().uuid(),
  conversationId: z.string().uuid().optional(),
});

export const ConfirmActionInputSchema = z.object({
  token: z.string().min(20).max(200),
  /** Required for BOOK. Fictional name typed by the user for the demo booking. */
  patientName: PatientNameSchema.optional(),
});

export const ConfirmActionResultSchema = z.object({
  kind: PendingActionKindSchema,
  appointment: AppointmentViewSchema,
  /** True when an earlier identical request already produced this result. */
  replayed: z.boolean(),
});
export type ConfirmActionResult = z.infer<typeof ConfirmActionResultSchema>;

// ---------------------------------------------------------------------------
// Knowledge base
// ---------------------------------------------------------------------------

const HEALTHCARE_DOC_TYPES = [
  'opening-hours',
  'booking-procedure',
  'cancellation-policy',
  'payment',
  'documents',
  'parking',
  'accessibility',
  'facilities',
  'insurance',
  'general',
] as const;
const STORE_DOC_TYPES = ['shipping', 'returns', 'warranty', 'payment', 'general'] as const;

/** Document types a domain may contain and its assistant may filter by. */
export const DOC_TYPES_BY_DOMAIN = {
  healthcare: HEALTHCARE_DOC_TYPES,
  store: STORE_DOC_TYPES,
} as const satisfies Record<DomainId, readonly string[]>;

export const DOC_TYPES = [...HEALTHCARE_DOC_TYPES, 'shipping', 'returns', 'warranty'] as const;
export const DocTypeSchema = z.enum(DOC_TYPES);
export type DocType = z.infer<typeof DocTypeSchema>;

export const RetrievalModeSchema = z.enum(['lexical', 'vector', 'hybrid']);
export type RetrievalMode = z.infer<typeof RetrievalModeSchema>;

export const KnowledgeFilterSchema = z
  .object({
    clinicSlug: z.string().max(80).optional(),
    language: LocaleSchema.optional(),
    docType: DocTypeSchema.optional(),
  })
  .strict();
export type KnowledgeFilter = z.infer<typeof KnowledgeFilterSchema>;

export const CitationSchema = z.object({
  /** 1-based marker used in answer text, e.g. [1]. */
  index: z.number().int().min(1),
  chunkId: z.string(),
  documentId: z.string(),
  title: z.string(),
  heading: z.string(),
  sourcePath: z.string(),
  docType: DocTypeSchema,
  language: LocaleSchema,
  clinicName: z.string().nullable(),
  snippet: z.string(),
  score: z.number(),
});
export type Citation = z.infer<typeof CitationSchema>;

// ---------------------------------------------------------------------------
// Agent
// ---------------------------------------------------------------------------

export const INTENTS = [
  'provider_search',
  'refine_search',
  'provider_details',
  'compare_providers',
  'availability',
  'knowledge_question',
  'book_appointment',
  'list_appointments',
  'cancel_appointment',
  'reschedule_appointment',
  'greeting',
  'medical_advice',
  'emergency',
  'out_of_scope',
  // Store support
  'product_search',
  'product_comparison',
  'stock_check',
  'order_status',
  'return_request',
] as const;
export const IntentSchema = z.enum(INTENTS);
export type Intent = z.infer<typeof IntentSchema>;

/** Structured output of the understanding step (LLM or rule-based). */
export const UnderstandingSchema = z.object({
  intent: IntentSchema,
  language: LocaleSchema,
  criteria: SearchCriteriaSchema,
  /** For knowledge questions: a standalone search query. */
  knowledgeQuery: z.string().max(300).nullable(),
  knowledgeFilter: KnowledgeFilterSchema.nullable(),
  /** 1-based positions in the last result list the user referred to ("the first two"). */
  referencedResults: z.array(z.number().int().min(1).max(20)).max(5),
  /** Names of providers mentioned explicitly. */
  providerNames: z.array(z.string().max(80)).max(5),
  /** True when the message only adjusts the previous search. */
  isRefinement: z.boolean(),
});
export type Understanding = z.infer<typeof UnderstandingSchema>;

/** Conversation state of the healthcare domain; other domains define their own. */
export const ConversationStateSchema = z.object({
  locale: LocaleSchema.default('en'),
  lastCriteria: SearchCriteriaSchema.nullable().default(null),
  /** Provider ids shown in the most recent result list, in display order. */
  lastProviderIds: z.array(z.string()).max(20).default([]),
  lastIntent: IntentSchema.nullable().default(null),
  turnCount: z.number().int().min(0).default(0),
});
export type ConversationState = z.infer<typeof ConversationStateSchema>;

export const ChatActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('show_slots'),
    providerId: z.string().max(80),
    date: LocalDateSchema.optional(),
  }),
  z.object({ type: z.literal('select_slot'), slotId: z.string().max(80) }),
  z.object({ type: z.literal('compare'), providerIds: z.array(z.string().max(80)).min(2).max(4) }),
  // Store support
  z.object({
    type: z.literal('compare_products'),
    productIds: z.array(z.string().max(80)).min(2).max(4),
  }),
  z.object({ type: z.literal('track_order'), reference: OrderReferenceSchema }),
  z.object({
    type: z.literal('return_order'),
    reference: OrderReferenceSchema,
    /** One item of an order with several. */
    productId: ProductIdSchema.optional(),
  }),
]);
export type ChatAction = z.infer<typeof ChatActionSchema>;

export const ChatRequestSchema = z
  .object({
    conversationId: z.string().uuid(),
    /**
     * Domain of a new conversation (healthcare when omitted). A stored conversation
     * keeps its own domain: a different value here is rejected, never applied.
     */
    domain: DomainIdSchema.optional(),
    locale: LocaleSchema,
    /** Plain-text user message. */
    text: z.string().trim().min(1).max(4000).optional(),
    /** Structured UI action (button click); bypasses language understanding. */
    action: ChatActionSchema.optional(),
    /** Demo when omitted. */
    ai: ChatAiSchema.optional(),
  })
  .refine((value) => Boolean(value.text) !== Boolean(value.action), {
    message: 'Provide exactly one of text or action',
  });
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

/** Short, user-visible progress labels. Never contains model reasoning. */
export const STATUS_STEPS = [
  'understanding',
  'searching_providers',
  'checking_availability',
  'retrieving_knowledge',
  'comparing',
  'preparing_confirmation',
  'loading_appointments',
  'searching_products',
  'checking_stock',
  'loading_orders',
  'checking_return',
  'writing_answer',
] as const;
export const StatusStepSchema = z.enum(STATUS_STEPS);
export type StatusStep = z.infer<typeof StatusStepSchema>;

/** Why a request to a language-model provider failed. */
export const ProviderErrorKindSchema = z.enum([
  'rate_limit',
  'timeout',
  'auth',
  // The account has no money or credit left.
  'insufficient_credit',
  'invalid_request',
  'server',
  'network',
  // The request succeeded but contained neither text nor a tool call.
  'empty_reply',
  'other',
]);
export type ProviderErrorKind = z.infer<typeof ProviderErrorKindSchema>;

/** Who did the work in a turn, and why the language model was not used if it was not. */
export const TurnExecutionSchema = z.object({
  /** guard: refused before planning. action: a button click. rules: rule-based planner. */
  planner: z.enum(['llm', 'rules', 'guard', 'action']),
  answer: z.enum(['llm', 'template']),
  /**
   * Set when a live provider was configured but its output was not (fully) used.
   * Such a turn must never count as a successful language-model execution.
   */
  fallback: z
    .enum([
      'simulated_outage',
      'planner_error',
      'ungrounded_plan',
      'answer_error',
      // The model stopped in the middle of its reply; the text is shown as it is.
      'partial_answer',
    ])
    .nullable(),
  /** What failed, when `fallback` is planner_error or answer_error. */
  errorKind: ProviderErrorKindSchema.nullable(),
  /** Knowledge search of this turn; null when the knowledge base was not searched. */
  evidence: z
    .object({
      retrieved: z.number().int(),
      /** Passages that passed the evidence gate. */
      accepted: z.number().int(),
    })
    .nullable(),
});
export type TurnExecution = z.infer<typeof TurnExecutionSchema>;

export const ResponseMetaSchema = z.object({
  provider: z.string(),
  model: z.string(),
  /** True when the text came from the deterministic mock, not a language model. */
  mock: z.boolean(),
  retrievalMode: z.string().nullable(),
  intent: IntentSchema.nullable(),
  latencyMs: z.number(),
  timeToFirstTokenMs: z.number().nullable(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  toolCalls: z.array(z.string()),
  degraded: z.boolean(),
  execution: TurnExecutionSchema,
  /** Absent in turns stored before the AI modes existed. */
  ai: AiTurnMetaSchema.optional(),
});
export type ResponseMeta = z.infer<typeof ResponseMetaSchema>;

export const ComparisonSchema = z.object({
  providers: z.array(ProviderSummarySchema).min(2).max(4),
  /** Fee difference between the most and least expensive provider. */
  feeSpreadVnd: z.number().int(),
});
export type Comparison = z.infer<typeof ComparisonSchema>;
