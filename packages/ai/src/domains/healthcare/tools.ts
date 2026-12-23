import { z } from 'zod';
import type { BookingService, DirectoryService, ProviderSearchService } from '@careguide/domain';
import {
  DOC_TYPES_BY_DOMAIN,
  LocalDateSchema,
  LocalTimeSchema,
  SearchCriteriaSchema,
  TimeOfDaySchema,
  localDateTimeToUtc,
  normalizeText,
  type ProviderSummary,
} from '@careguide/shared';
import { clarifyTool, knowledgeTool } from '../../agent/common-tools.js';
import { ToolError, defineTool, type ToolCatalog, type ToolContext } from '../../agent/domain.js';
import { clinicAlias, clinicsNamed, type NluVocabulary } from './nlu.js';

/**
 * Tools of the healthcare example. Confirming a booking, a cancellation or a new time
 * is deliberately not a tool: those are REST endpoints that need a single-use token
 * from the user's browser and an explicit click.
 */
export interface HealthcareServices {
  search: ProviderSearchService;
  directory: DirectoryService;
  booking: BookingService;
}

const ProviderIdSchema = z
  .string()
  .min(3)
  .max(80)
  .describe('Provider id exactly as returned by a previous tool result');

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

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

function assertKnown(ctx: ToolContext, providerId: string): void {
  if (!ctx.knownIds.has(providerId))
    throw new ToolError(
      'UNKNOWN_PROVIDER_REFERENCE',
      'Provider id was not returned by a previous search in this conversation',
    );
}

/**
 * A model tends to write a clinic's full name where a slug is expected
 * ("lakeside-international-clinic"). Map it only when exactly one clinic fits; an
 * unknown or ambiguous clinic is an error, never an unfiltered search.
 */
export function resolveClinicSlug(value: string, clinics: NluVocabulary['clinics']): string {
  if (clinics.some((c) => c.slug === value)) return value;
  const spoken = normalizeText(value.replace(/[-_]+/g, ' '));
  const alias = clinicAlias(spoken);
  const matches = clinics.filter(
    (c) => normalizeText(c.name) === spoken || (alias !== '' && c.aliases.includes(alias)),
  );
  if (matches.length === 1) return matches[0]!.slug;
  throw new ToolError(
    'UNKNOWN_CLINIC',
    `No single clinic matches that name. Clinic slugs: ${clinics.map((c) => c.slug).join(', ')}`,
  );
}

export function createHealthcareTools(
  { search, directory, booking }: HealthcareServices,
  vocabulary: () => Promise<NluVocabulary>,
): ToolCatalog {
  const clinicFilter = async (clinicSlug: string | undefined) =>
    clinicSlug ? { clinicSlug: resolveClinicSlug(clinicSlug, (await vocabulary()).clinics) } : {};

  return {
    searchProviders: defineTool({
      description:
        'Search fictional providers in the database by specialty, district, clinic, fee range, date, weekday, time of day, spoken language and consultation type. Returns real records only.',
      input: SearchCriteriaSchema.describe(
        'Structured provider search. Omit fields the user did not specify.',
      ),
      effect: 'read',
      status: 'searching_providers',
      logged: [
        'specialty',
        'minFeeVnd',
        'maxFeeVnd',
        'date',
        'weekday',
        'timeOfDay',
        'language',
        'consultationType',
      ],
      async execute(requested, ctx) {
        const criteria = { ...requested, ...(await clinicFilter(requested.clinicSlug)) };
        const result = await search.search(criteria, { pageSize: 6, now: ctx.now });
        const ids = result.items.map((p) => p.id);
        return {
          raw: result,
          modelOutput: {
            total: result.total,
            criteria,
            results: result.items.map(compactProvider),
          },
          cards: [
            { type: 'providers', data: { criteria, total: result.total, items: result.items } },
          ],
          entityIds: ids,
        };
      },
    }),

    searchClinics: defineTool({
      description:
        'List clinics, optionally by district, weekend opening (sat/sun) or reception language.',
      input: z
        .object({
          district: z.string().max(60).optional().describe('District slug, e.g. "cau-giay"'),
          openOn: z.enum(['sat', 'sun']).optional(),
          language: z.string().max(5).optional(),
        })
        .strict(),
      effect: 'read',
      status: 'searching_providers',
      logged: ['openOn'],
      lookup: true,
      async execute(filter) {
        const clinics = await directory.searchClinics(filter);
        return {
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
    }),

    getProviderDetails: defineTool({
      description: 'Administrative details for one provider (fees, clinic, languages, services).',
      input: z.object({ providerId: ProviderIdSchema }).strict(),
      effect: 'read',
      status: 'searching_providers',
      logged: ['providerId'],
      lookup: true,
      async execute({ providerId }, ctx) {
        assertKnown(ctx, providerId);
        const details = await directory.getProviderDetails(providerId, ctx.now);
        return {
          raw: details,
          modelOutput: {
            ...compactProvider(details, 0),
            services: details.services,
            clinicOpeningHours: details.clinicDetails.openingHours,
          },
          cards: [{ type: 'provider', data: details }],
          entityIds: [details.id],
        };
      },
    }),

    getAvailableSlots: defineTool({
      description:
        'Bookable appointment slots for one provider, optionally for a date and part of day.',
      input: z
        .object({
          providerId: ProviderIdSchema,
          date: LocalDateSchema.optional(),
          timeOfDay: TimeOfDaySchema.optional(),
          /** Set when choosing a new time for an existing appointment. */
          // A pattern instead of .uuid(): Gemini does not document support for `format: "uuid"`.
          rescheduleAppointmentId: z.string().regex(UUID).optional(),
        })
        .strict(),
      effect: 'read',
      status: 'checking_availability',
      logged: ['providerId', 'date', 'timeOfDay'],
      templated: true,
      lookup: true,
      async execute({ providerId, date, timeOfDay, rescheduleAppointmentId }, ctx) {
        if (!rescheduleAppointmentId) assertKnown(ctx, providerId);
        const [details, slots] = await Promise.all([
          directory.getProviderDetails(providerId, ctx.now),
          directory.getAvailableSlots(providerId, { date, timeOfDay }, ctx.now, 40),
        ]);
        return {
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
          entityIds: [details.id],
        };
      },
    }),

    compareProviders: defineTool({
      description:
        'Side-by-side administrative comparison of 2-4 providers. Never rank clinical quality.',
      input: z.object({ providerIds: z.array(ProviderIdSchema).min(2).max(4) }).strict(),
      effect: 'read',
      status: 'comparing',
      logged: ['providerIds'],
      async execute({ providerIds }, ctx) {
        providerIds.forEach((id) => assertKnown(ctx, id));
        const comparison = await directory.compareProviders(providerIds, ctx.now);
        return {
          raw: comparison,
          modelOutput: {
            providers: comparison.providers.map(compactProvider),
            feeSpreadVnd: comparison.feeSpreadVnd,
          },
          cards: [{ type: 'comparison', data: comparison }],
          entityIds: comparison.providers.map((p) => p.id),
        };
      },
    }),

    prepareAppointment: defineTool({
      description:
        'Prepare a booking summary for an available slot. This does NOT book: the user confirms in the interface.',
      input: z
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
      effect: 'prepare',
      status: 'preparing_confirmation',
      templated: true,
      async execute(input, ctx) {
        let slotId: string;
        if (input.slotId) {
          const slot = await directory.getSlot(input.slotId);
          assertKnown(ctx, slot.providerId);
          slotId = slot.id;
        } else {
          assertKnown(ctx, input.providerId!);
          // Resolve the slot from the database; never trust a model-supplied slot id.
          const startsAt = localDateTimeToUtc(input.date!, input.time!).toISOString();
          const { slots } = await directory.getAvailableSlots(
            input.providerId!,
            { date: input.date },
            ctx.now,
            100,
          );
          const match = slots.find((s) => s.startsAt === startsAt);
          if (!match)
            throw new ToolError(
              'SLOT_NOT_FOUND',
              'No available slot at that time for this provider',
            );
          slotId = match.id;
        }
        const summary = await booking.prepareBooking(ctx.userId, slotId, ctx.conversationId);
        // The token goes to the browser card only; the model sees a redacted summary.
        const { token: _token, ...redacted } = summary;
        return {
          raw: summary,
          modelOutput: { prepared: true, ...redacted },
          cards: [{ type: 'confirmation', data: summary }],
        };
      },
    }),

    getAppointments: defineTool({
      description: "List the current user's demo appointments.",
      input: z
        .object({
          scope: z.enum(['upcoming', 'past', 'all']).default('upcoming'),
          purpose: z.enum(['view', 'cancel', 'reschedule']).default('view'),
        })
        .strict(),
      effect: 'read',
      status: 'loading_appointments',
      logged: ['scope', 'purpose'],
      templated: true,
      lookup: true,
      async execute({ scope, purpose }, ctx) {
        const items = await booking.listAppointments(ctx.userId, scope);
        return {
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
    }),

    prepareCancellation: defineTool({
      description:
        'Prepare a cancellation for one of the user’s appointments by reference code. The user confirms in the interface.',
      input: z
        .object({ referenceCode: z.string().regex(/^CG-[A-Z0-9]{6}$/) })
        .strict()
        .describe(
          'Prepare (not perform) a cancellation. The user must confirm it in the interface.',
        ),
      effect: 'prepare',
      status: 'preparing_confirmation',
      templated: true,
      async execute({ referenceCode }, ctx) {
        const items = await booking.listAppointments(ctx.userId, 'upcoming');
        const appointment = items.find((a) => a.referenceCode === referenceCode);
        if (!appointment)
          throw new ToolError(
            'APPOINTMENT_NOT_FOUND',
            'No upcoming appointment with that reference code',
          );
        const summary = await booking.prepareCancellation(
          ctx.userId,
          appointment.id,
          ctx.conversationId,
        );
        const { token: _token, ...redacted } = summary;
        return {
          raw: summary,
          modelOutput: { prepared: true, ...redacted },
          cards: [{ type: 'confirmation', data: summary }],
        };
      },
    }),

    searchKnowledgeBase: knowledgeTool({
      description:
        'Search the clinic knowledge base (opening hours, booking, cancellation, payment, documents, parking, accessibility, facilities, demo insurance). Use for any policy or practical question.',
      filters: {
        clinicSlug: z.string().max(80).optional(),
        docType: z.enum(DOC_TYPES_BY_DOMAIN.healthcare).optional(),
      },
      async resolve(filter, query) {
        // A question that names one clinic is about that clinic, even when the planner
        // left the filter out: the parking rules of another clinic are a wrong answer.
        const named = clinicsNamed(normalizeText(query), await vocabulary());
        const clinicSlug = filter.clinicSlug ?? (named.length === 1 ? named[0] : undefined);
        return { ...filter, ...(await clinicFilter(clinicSlug)) };
      },
    }),

    askClarification: clarifyTool,
  };
}
