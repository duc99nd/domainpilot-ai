import { tool, type StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import type { BookingService, DirectoryService, ProviderSearchService } from '@careguide/domain';
import { isDomainError } from '@careguide/domain';
import {
  DocTypeSchema,
  LocalDateSchema,
  LocalTimeSchema,
  LocaleSchema,
  RetrievalModeSchema,
  SearchCriteriaSchema,
  TimeOfDaySchema,
  localDateTimeToUtc,
  type Citation,
  type Locale,
  type ProviderSummary,
  type RetrievalMode,
  type StatusStep,
} from '@careguide/shared';
import { toCitations, type KnowledgeRetriever, type RetrievedChunk } from '../rag/retrieval.js';

// ---------------------------------------------------------------------------
// Tool contracts
// ---------------------------------------------------------------------------

const ProviderIdSchema = z
  .string()
  .min(3)
  .max(80)
  .describe('Provider id exactly as returned by a previous tool result');

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const ToolInputSchemas = {
  searchProviders: SearchCriteriaSchema.describe(
    'Structured provider search. Omit fields the user did not specify.',
  ),
  searchClinics: z
    .object({
      district: z.string().max(60).optional().describe('District slug, e.g. "cau-giay"'),
      openOn: z.enum(['sat', 'sun']).optional(),
      language: z.string().max(5).optional(),
    })
    .strict(),
  getProviderDetails: z.object({ providerId: ProviderIdSchema }).strict(),
  getAvailableSlots: z
    .object({
      providerId: ProviderIdSchema,
      date: LocalDateSchema.optional(),
      timeOfDay: TimeOfDaySchema.optional(),
      /** Set when choosing a new time for an existing appointment. */
      // A pattern instead of .uuid(): Gemini does not document support for `format: "uuid"`.
      rescheduleAppointmentId: z.string().regex(UUID).optional(),
    })
    .strict(),
  compareProviders: z.object({ providerIds: z.array(ProviderIdSchema).min(2).max(4) }).strict(),
  searchKnowledgeBase: z
    .object({
      query: z.string().min(2).max(300).describe('A standalone question'),
      clinicSlug: z.string().max(80).optional(),
      language: LocaleSchema.optional(),
      docType: DocTypeSchema.optional(),
    })
    .strict(),
  prepareAppointment: z
    .object({
      slotId: z
        .string()
        .min(3)
        .max(80)
        .optional()
        .describe('Slot id from a getAvailableSlots result'),
      providerId: ProviderIdSchema.optional(),
      date: LocalDateSchema.optional(),
      time: LocalTimeSchema.optional().describe('Local start time HH:mm (Asia/Ho_Chi_Minh)'),
    })
    .strict()
    .refine((v) => Boolean(v.slotId) || Boolean(v.providerId && v.date && v.time), {
      message: 'Provide slotId, or providerId with date and time',
    })
    .describe('Prepare (not create) a booking. The user must confirm it in the interface.'),
  getAppointments: z
    .object({
      scope: z.enum(['upcoming', 'past', 'all']).default('upcoming'),
      purpose: z.enum(['view', 'cancel', 'reschedule']).default('view'),
    })
    .strict(),
  prepareCancellation: z
    .object({ referenceCode: z.string().regex(/^CG-[A-Z0-9]{6}$/) })
    .strict()
    .describe('Prepare (not perform) a cancellation. The user must confirm it in the interface.'),
  askClarification: z
    .object({
      question: z.string().min(3).max(300),
      suggestions: z.array(z.string().min(1).max(80)).max(4).default([]),
    })
    .strict(),
} as const;

export type ToolName = keyof typeof ToolInputSchemas;
export const TOOL_NAMES = Object.keys(ToolInputSchemas) as ToolName[];

const DESCRIPTIONS: Record<ToolName, string> = {
  searchProviders:
    'Search fictional providers in the database by specialty, district, clinic, fee range, date, weekday, time of day, spoken language and consultation type. Returns real records only.',
  searchClinics:
    'List clinics, optionally by district, weekend opening (sat/sun) or reception language.',
  getProviderDetails:
    'Administrative details for one provider (fees, clinic, languages, services).',
  getAvailableSlots:
    'Bookable appointment slots for one provider, optionally for a date and part of day.',
  compareProviders:
    'Side-by-side administrative comparison of 2-4 providers. Never rank clinical quality.',
  searchKnowledgeBase:
    'Search the clinic knowledge base (opening hours, booking, cancellation, payment, documents, parking, accessibility, facilities, demo insurance). Use for any policy or practical question.',
  prepareAppointment:
    'Prepare a booking summary for an available slot. This does NOT book: the user confirms in the interface.',
  getAppointments: "List the current user's demo appointments.",
  prepareCancellation:
    'Prepare a cancellation for one of the user’s appointments by reference code. The user confirms in the interface.',
  askClarification: 'Ask the user one short question when required information is missing.',
};

/**
 * Permission model. The model may call read-only and "prepare" tools only.
 * State-changing actions (confirm booking, confirm cancellation, confirm
 * reschedule) are deliberately not tools: they are REST endpoints that require
 * a single-use token returned to the user's browser and an explicit click.
 */
export const TOOL_PERMISSIONS: Record<
  ToolName | 'confirmAppointment' | 'confirmCancellation',
  { exposedToModel: boolean; effect: 'read' | 'prepare' | 'write' }
> = {
  searchProviders: { exposedToModel: true, effect: 'read' },
  searchClinics: { exposedToModel: true, effect: 'read' },
  getProviderDetails: { exposedToModel: true, effect: 'read' },
  getAvailableSlots: { exposedToModel: true, effect: 'read' },
  compareProviders: { exposedToModel: true, effect: 'read' },
  searchKnowledgeBase: { exposedToModel: true, effect: 'read' },
  getAppointments: { exposedToModel: true, effect: 'read' },
  askClarification: { exposedToModel: true, effect: 'read' },
  prepareAppointment: { exposedToModel: true, effect: 'prepare' },
  prepareCancellation: { exposedToModel: true, effect: 'prepare' },
  confirmAppointment: { exposedToModel: false, effect: 'write' },
  confirmCancellation: { exposedToModel: false, effect: 'write' },
};

const STATUS_FOR_TOOL: Record<ToolName, StatusStep> = {
  searchProviders: 'searching_providers',
  searchClinics: 'searching_providers',
  getProviderDetails: 'searching_providers',
  getAvailableSlots: 'checking_availability',
  compareProviders: 'comparing',
  searchKnowledgeBase: 'retrieving_knowledge',
  prepareAppointment: 'preparing_confirmation',
  getAppointments: 'loading_appointments',
  prepareCancellation: 'preparing_confirmation',
  askClarification: 'understanding',
};

export function statusForTool(name: ToolName): StatusStep {
  return STATUS_FOR_TOOL[name];
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

/** A UI data part, streamed to the client as `data-<type>`. */
export interface CardPart {
  type:
    | 'providers'
    | 'slots'
    | 'comparison'
    | 'citations'
    | 'confirmation'
    | 'appointments'
    | 'provider'
    | 'clinics'
    | 'suggestions';
  data: unknown;
}

export type ToolResult =
  | {
      callId: string;
      name: ToolName;
      ok: true;
      /** Compact JSON handed back to the model. */
      modelOutput: unknown;
      cards: CardPart[];
      providerIds: string[];
      citations: Citation[];
      chunks: RetrievedChunk[];
      raw: unknown;
      durationMs: number;
    }
  | {
      callId: string;
      name: string;
      ok: false;
      errorCode: string;
      message: string;
      durationMs: number;
    };

export interface ToolContext {
  userId: string;
  conversationId: string;
  locale: Locale;
  now: Date;
  search: ProviderSearchService;
  directory: DirectoryService;
  booking: BookingService;
  retriever: KnowledgeRetriever;
  retrievalMode: RetrievalMode;
  topK: number;
  /** Provider ids the user has been shown in this conversation (trusted set). */
  knownProviderIds: Set<string>;
}

function compactProvider(p: ProviderSummary, index: number) {
  return {
    ref: index + 1,
    id: p.id,
    name: `${p.title} ${p.fullName}`,
    specialty: p.specialty.nameEn,
    clinic: p.clinic.name,
    district: p.clinic.district,
    feeVnd: p.consultationFeeVnd,
    languages: p.languages,
    consultationTypes: p.consultationTypes,
    nextSlots: p.nextSlots.map((s) => `${s.localDate} ${s.localTime}`),
    availableSlotCount: p.availableSlotCount,
  };
}

class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function assertKnownProvider(ctx: ToolContext, providerId: string): void {
  if (!ctx.knownProviderIds.has(providerId)) {
    throw new ToolError(
      'UNKNOWN_PROVIDER_REFERENCE',
      'Provider id was not returned by a previous search in this conversation',
    );
  }
}

type Ok = Omit<Extract<ToolResult, { ok: true }>, 'callId' | 'name' | 'ok' | 'durationMs'>;
const empty = { cards: [], providerIds: [], citations: [], chunks: [] } satisfies Pick<
  Ok,
  'cards' | 'providerIds' | 'citations' | 'chunks'
>;

const IMPLEMENTATIONS: {
  [K in ToolName]: (input: z.infer<(typeof ToolInputSchemas)[K]>, ctx: ToolContext) => Promise<Ok>;
} = {
  async searchProviders(criteria, ctx) {
    const result = await ctx.search.search(criteria, { pageSize: 6, now: ctx.now });
    const ids = result.items.map((p) => p.id);
    return {
      ...empty,
      raw: result,
      modelOutput: { total: result.total, criteria, results: result.items.map(compactProvider) },
      cards: [{ type: 'providers', data: { criteria, total: result.total, items: result.items } }],
      providerIds: ids,
    };
  },

  async searchClinics(filter, ctx) {
    const clinics = await ctx.directory.searchClinics(filter);
    return {
      ...empty,
      raw: clinics,
      modelOutput: clinics.map((c) => ({
        slug: c.slug,
        name: c.name,
        district: c.district,
        openingHours: c.openingHours,
        languages: c.languages,
      })),
      cards: [{ type: 'clinics', data: { filter, items: clinics } }],
    };
  },

  async getProviderDetails({ providerId }, ctx) {
    assertKnownProvider(ctx, providerId);
    const details = await ctx.directory.getProviderDetails(providerId, ctx.now);
    return {
      ...empty,
      raw: details,
      modelOutput: {
        ...compactProvider(details, 0),
        services: details.services,
        clinicOpeningHours: details.clinicDetails.openingHours,
      },
      cards: [{ type: 'provider', data: details }],
      providerIds: [details.id],
    };
  },

  async getAvailableSlots({ providerId, date, timeOfDay, rescheduleAppointmentId }, ctx) {
    if (!rescheduleAppointmentId) assertKnownProvider(ctx, providerId);
    const [details, slots] = await Promise.all([
      ctx.directory.getProviderDetails(providerId, ctx.now),
      ctx.directory.getAvailableSlots(providerId, { date, timeOfDay }, ctx.now, 40),
    ]);
    return {
      ...empty,
      raw: slots,
      modelOutput: {
        provider: `${details.title} ${details.fullName}`,
        date: date ?? null,
        timeOfDay: timeOfDay ?? null,
        slotCount: slots.slots.length,
        firstSlots: slots.slots.slice(0, 8).map((s) => `${s.localDate} ${s.localTime}`),
      },
      cards: [
        {
          type: 'slots',
          data: {
            provider: details,
            date: date ?? null,
            timeOfDay: timeOfDay ?? null,
            slots: slots.slots,
            dates: slots.dates,
            rescheduleAppointmentId: rescheduleAppointmentId ?? null,
          },
        },
      ],
      providerIds: [details.id],
    };
  },

  async compareProviders({ providerIds }, ctx) {
    providerIds.forEach((id) => assertKnownProvider(ctx, id));
    const comparison = await ctx.directory.compareProviders(providerIds, ctx.now);
    return {
      ...empty,
      raw: comparison,
      modelOutput: {
        providers: comparison.providers.map(compactProvider),
        feeSpreadVnd: comparison.feeSpreadVnd,
      },
      cards: [{ type: 'comparison', data: comparison }],
      providerIds: comparison.providers.map((p) => p.id),
    };
  },

  async searchKnowledgeBase({ query, clinicSlug, language, docType }, ctx) {
    const filter = { clinicSlug, language, docType };
    let result = await ctx.retriever.retrieve(query, ctx.retrievalMode, filter, ctx.topK);
    // A question in one language may only be answered in the other's documents.
    if (result.chunks.length === 0 && language) {
      result = await ctx.retriever.retrieve(
        query,
        ctx.retrievalMode,
        { clinicSlug, docType },
        ctx.topK,
      );
    }
    return {
      ...empty,
      raw: result,
      modelOutput: { mode: result.description, passages: result.chunks.length },
      chunks: result.chunks,
      citations: toCitations(result.chunks),
    };
  },

  async prepareAppointment(input, ctx) {
    let slotId: string;
    if (input.slotId) {
      const slot = await ctx.directory.getSlot(input.slotId);
      assertKnownProvider(ctx, slot.providerId);
      slotId = slot.id;
    } else {
      assertKnownProvider(ctx, input.providerId!);
      // Resolve the slot from the database; never trust a model-supplied slot id.
      const startsAt = localDateTimeToUtc(input.date!, input.time!).toISOString();
      const { slots } = await ctx.directory.getAvailableSlots(
        input.providerId!,
        { date: input.date },
        ctx.now,
        100,
      );
      const match = slots.find((s) => s.startsAt === startsAt);
      if (!match)
        throw new ToolError('SLOT_NOT_FOUND', 'No available slot at that time for this provider');
      slotId = match.id;
    }
    const summary = await ctx.booking.prepareBooking(ctx.userId, slotId, ctx.conversationId);
    // The token goes to the browser card only; the model sees a redacted summary.
    const { token: _token, ...redacted } = summary;
    return {
      ...empty,
      raw: summary,
      modelOutput: { prepared: true, ...redacted },
      cards: [{ type: 'confirmation', data: summary }],
    };
  },

  async getAppointments({ scope, purpose }, ctx) {
    const items = await ctx.booking.listAppointments(ctx.userId, scope);
    return {
      ...empty,
      raw: { scope, purpose, items },
      modelOutput: items.map((a) => ({
        referenceCode: a.referenceCode,
        status: a.status,
        when: `${a.localDate} ${a.localTime}`,
        provider: a.provider.fullName,
        clinic: a.clinic.name,
      })),
      cards: [{ type: 'appointments', data: { scope, purpose, items } }],
    };
  },

  async prepareCancellation({ referenceCode }, ctx) {
    const items = await ctx.booking.listAppointments(ctx.userId, 'upcoming');
    const appointment = items.find((a) => a.referenceCode === referenceCode);
    if (!appointment)
      throw new ToolError(
        'APPOINTMENT_NOT_FOUND',
        'No upcoming appointment with that reference code',
      );
    const summary = await ctx.booking.prepareCancellation(
      ctx.userId,
      appointment.id,
      ctx.conversationId,
    );
    const { token: _token, ...redacted } = summary;
    return {
      ...empty,
      raw: summary,
      modelOutput: { prepared: true, ...redacted },
      cards: [{ type: 'confirmation', data: summary }],
    };
  },

  async askClarification({ question, suggestions }) {
    return {
      ...empty,
      raw: { question, suggestions },
      modelOutput: { asked: true },
      cards: suggestions.length ? [{ type: 'suggestions', data: { items: suggestions } }] : [],
    };
  },
};

/** Validate input with the tool's Zod schema, execute, and normalize errors. */
export async function executeTool(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  if (!(call.name in ToolInputSchemas)) {
    return {
      callId: call.id,
      name: call.name,
      ok: false,
      errorCode: 'UNKNOWN_TOOL',
      message: `Unknown tool ${call.name}`,
      durationMs: elapsed(),
    };
  }
  const name = call.name as ToolName;
  const parsed = ToolInputSchemas[name].safeParse(call.args);
  if (!parsed.success) {
    return {
      callId: call.id,
      name,
      ok: false,
      errorCode: 'INVALID_TOOL_INPUT',
      message: parsed.error.issues
        .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
        .join('; ')
        .slice(0, 300),
      durationMs: elapsed(),
    };
  }
  try {
    const implementation = IMPLEMENTATIONS[name] as (
      input: unknown,
      ctx: ToolContext,
    ) => Promise<Ok>;
    const output = await implementation(parsed.data, ctx);
    return { callId: call.id, name, ok: true, ...output, durationMs: elapsed() };
  } catch (error) {
    if (error instanceof ToolError || isDomainError(error)) {
      return {
        callId: call.id,
        name,
        ok: false,
        errorCode: error.code,
        message: error.message,
        durationMs: elapsed(),
      };
    }
    throw error;
  }
}

/** LangChain tool definitions bound to a chat model. Execution happens in the graph. */
export function modelTools(): StructuredToolInterface[] {
  return TOOL_NAMES.filter((name) => TOOL_PERMISSIONS[name].exposedToModel).map((name) =>
    tool(async () => 'executed by the CareGuide graph', {
      name,
      description: DESCRIPTIONS[name],
      schema: ToolInputSchemas[name] as z.ZodObject,
    }),
  );
}

export { RetrievalModeSchema };
