import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { DirectoryService, ProviderSearchService } from '@careguide/domain';
import {
  ConsultationTypeSchema,
  LocalDateSchema,
  PaginationSchema,
  SearchCriteriaSchema,
  SpecialtyCodeSchema,
  SpokenLanguageSchema,
  TimeOfDaySchema,
} from '@careguide/shared';
import { DIRECTORY, SEARCH } from '../common/tokens.js';
import { ZodPipe, jsonSchema } from '../common/zod.js';

const csvNumber = z.coerce.number().int().min(0);

/** Query-string form of SearchCriteria (strings coerced to typed values). */
const ProviderQuerySchema = PaginationSchema.extend({
  specialty: SpecialtyCodeSchema.optional(),
  district: z.string().max(60).optional(),
  clinic: z.string().max(80).optional(),
  q: z.string().max(80).optional(),
  minFee: csvNumber.optional(),
  maxFee: csvNumber.optional(),
  date: LocalDateSchema.optional(),
  weekday: z.coerce.number().int().min(1).max(7).optional(),
  timeOfDay: TimeOfDaySchema.optional(),
  language: SpokenLanguageSchema.optional(),
  consultationType: ConsultationTypeSchema.optional(),
  sort: z.enum(['fee_asc', 'fee_desc', 'name']).default('fee_asc'),
});
type ProviderQuery = z.infer<typeof ProviderQuerySchema>;

const SlotsQuerySchema = z.object({
  date: LocalDateSchema.optional(),
  timeOfDay: TimeOfDaySchema.optional(),
});

const CompareSchema = z.object({ providerIds: z.array(z.string().max(80)).min(2).max(4) });

@ApiTags('directory')
@Controller()
export class DirectoryController {
  constructor(
    @Inject(SEARCH) private readonly search: ProviderSearchService,
    @Inject(DIRECTORY) private readonly directory: DirectoryService,
  ) {}

  @Get('providers')
  @ApiOperation({ summary: 'Search providers with deterministic structured filters' })
  @ApiQuery({ name: 'specialty', required: false, enum: SpecialtyCodeSchema.options })
  @ApiQuery({ name: 'district', required: false, example: 'cau-giay' })
  @ApiQuery({ name: 'maxFee', required: false, example: 500000 })
  @ApiQuery({ name: 'date', required: false, example: '2026-12-24' })
  @ApiQuery({ name: 'timeOfDay', required: false, enum: TimeOfDaySchema.options })
  async providers(@Query(new ZodPipe(ProviderQuerySchema)) query: ProviderQuery) {
    const criteria = SearchCriteriaSchema.parse({
      specialty: query.specialty,
      district: query.district,
      clinicSlug: query.clinic,
      nameQuery: query.q,
      minFeeVnd: query.minFee,
      maxFeeVnd: query.maxFee,
      date: query.date,
      weekday: query.weekday,
      timeOfDay: query.timeOfDay,
      language: query.language,
      consultationType: query.consultationType,
    });
    return this.search.search(criteria, {
      page: query.page,
      pageSize: query.pageSize,
      sort: query.sort,
    });
  }

  @Get('providers/:idOrSlug')
  @ApiOperation({ summary: 'Provider details, clinic information and services' })
  provider(@Param('idOrSlug') idOrSlug: string) {
    return this.directory.getProviderDetails(idOrSlug);
  }

  @Get('providers/:idOrSlug/slots')
  @ApiOperation({ summary: 'Bookable slots for a provider (Asia/Ho_Chi_Minh)' })
  slots(
    @Param('idOrSlug') idOrSlug: string,
    @Query(new ZodPipe(SlotsQuerySchema)) query: z.infer<typeof SlotsQuerySchema>,
  ) {
    return this.directory.getAvailableSlots(idOrSlug, query);
  }

  @Post('providers/compare')
  @ApiOperation({ summary: 'Compare 2-4 providers using stored administrative data' })
  @ApiBody({ schema: jsonSchema(CompareSchema) })
  compare(@Body(new ZodPipe(CompareSchema)) body: z.infer<typeof CompareSchema>) {
    return this.directory.compareProviders(body.providerIds);
  }

  @Get('clinics')
  @ApiOperation({ summary: 'List clinics' })
  clinics() {
    return this.directory.listClinics();
  }

  @Get('clinics/:idOrSlug')
  @ApiOperation({ summary: 'Clinic details' })
  clinic(@Param('idOrSlug') idOrSlug: string) {
    return this.directory.getClinic(idOrSlug);
  }

  @Get('meta')
  @ApiOperation({ summary: 'Filter vocabularies: specialties and districts' })
  async meta() {
    const [specialties, districts] = await Promise.all([
      this.directory.listSpecialties(),
      this.directory.listDistricts(),
    ]);
    return { specialties, districts };
  }
}
