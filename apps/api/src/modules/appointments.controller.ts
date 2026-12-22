import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { BookingService } from '@careguide/domain';
import {
  ConfirmActionInputSchema,
  PrepareBookingInputSchema,
  PrepareCancelInputSchema,
  PrepareRescheduleInputSchema,
} from '@careguide/shared';
import { UserId } from '../common/session.js';
import { BOOKING } from '../common/tokens.js';
import { ZodPipe, jsonSchema } from '../common/zod.js';
import { ConversationLog } from './conversation-log.js';

export const CancelConfirmationSchema = ConfirmActionInputSchema.pick({ token: true });

const ScopeSchema = z.object({ scope: z.enum(['upcoming', 'past', 'all']).default('all') });

/**
 * Appointment endpoints. "prepare" endpoints never change appointments; they
 * return a summary and a single-use confirmation token. Only POST /confirmations
 * — triggered by the user's explicit click — executes an action.
 */
@ApiTags('appointments')
@Controller()
export class AppointmentsController {
  constructor(
    @Inject(BOOKING) private readonly booking: BookingService,
    @Inject(ConversationLog) private readonly log: ConversationLog,
  ) {}

  @Get('appointments')
  @ApiOperation({ summary: "List the caller's demo appointments" })
  list(
    @UserId() userId: string,
    @Query(new ZodPipe(ScopeSchema)) query: z.infer<typeof ScopeSchema>,
  ) {
    return this.booking.listAppointments(userId, query.scope);
  }

  @Get('appointments/:id')
  @ApiOperation({ summary: 'Get one of the caller’s appointments' })
  get(@UserId() userId: string, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.booking.getAppointment(userId, id);
  }

  @Post('appointments/prepare')
  @HttpCode(200)
  @ApiOperation({ summary: 'Prepare a booking (no side effects on appointments)' })
  @ApiBody({ schema: jsonSchema(PrepareBookingInputSchema) })
  prepare(
    @UserId() userId: string,
    @Body(new ZodPipe(PrepareBookingInputSchema)) body: z.infer<typeof PrepareBookingInputSchema>,
  ) {
    return this.booking.prepareBooking(userId, body.slotId, body.conversationId);
  }

  @Post('appointments/cancel/prepare')
  @HttpCode(200)
  @ApiOperation({ summary: 'Prepare a cancellation' })
  @ApiBody({ schema: jsonSchema(PrepareCancelInputSchema) })
  prepareCancel(
    @UserId() userId: string,
    @Body(new ZodPipe(PrepareCancelInputSchema)) body: z.infer<typeof PrepareCancelInputSchema>,
  ) {
    return this.booking.prepareCancellation(userId, body.appointmentId, body.conversationId);
  }

  @Post('appointments/reschedule/prepare')
  @HttpCode(200)
  @ApiOperation({ summary: 'Prepare a reschedule to another slot with the same provider' })
  @ApiBody({ schema: jsonSchema(PrepareRescheduleInputSchema) })
  prepareReschedule(
    @UserId() userId: string,
    @Body(new ZodPipe(PrepareRescheduleInputSchema))
    body: z.infer<typeof PrepareRescheduleInputSchema>,
  ) {
    return this.booking.prepareReschedule(
      userId,
      body.appointmentId,
      body.newSlotId,
      body.conversationId,
    );
  }

  @Post('confirmations')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirm a prepared action (human-in-the-loop gate). Idempotent per token.',
  })
  @ApiBody({ schema: jsonSchema(ConfirmActionInputSchema) })
  async confirm(
    @UserId() userId: string,
    @Body(new ZodPipe(ConfirmActionInputSchema)) body: z.infer<typeof ConfirmActionInputSchema>,
  ) {
    const result = await this.booking.confirm(userId, body.token, body.patientName);
    if (!result.replayed)
      await this.log.recordConfirmation(userId, body.token, {
        type: 'data-appointment',
        data: result,
      });
    return result;
  }

  @Post('confirmations/cancel')
  @HttpCode(204)
  @ApiOperation({ summary: 'Dismiss a prepared action so that it can no longer be confirmed' })
  @ApiBody({ schema: jsonSchema(CancelConfirmationSchema) })
  async cancel(
    @UserId() userId: string,
    @Body(new ZodPipe(CancelConfirmationSchema)) body: z.infer<typeof CancelConfirmationSchema>,
  ) {
    await this.booking.cancelConfirmation(userId, body.token);
  }
}
