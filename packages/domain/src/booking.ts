import { randomUUID } from 'node:crypto';
import type { Database, Prisma } from '@careguide/database';
import {
  BOOKING_POLICY,
  PatientNameSchema,
  earliestBookableStart,
  earliestChangeableStart,
  isChangeWindowOpen,
  type AppointmentView,
  type ConfirmActionResult,
  type ConfirmationSummary,
  type PendingActionKind,
} from '@careguide/shared';
import { z } from 'zod';
import {
  Confirmations,
  randomReference,
  systemClock,
  type Clock,
  type Tx,
} from './confirmations.js';
import { DomainError, isExclusionViolation, isUniqueViolation } from './errors.js';
import { appointmentInclude, toAppointmentView, toSlotView } from './mappers.js';

const ActionPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('BOOK'), slotId: z.string() }),
  z.object({ kind: z.literal('CANCEL'), appointmentId: z.string() }),
  z.object({ kind: z.literal('RESCHEDULE'), appointmentId: z.string(), newSlotId: z.string() }),
]);
type ActionPayload = z.infer<typeof ActionPayloadSchema>;
type BookPayload = Extract<ActionPayload, { kind: 'BOOK' }>;
type CancelPayload = Extract<ActionPayload, { kind: 'CANCEL' }>;
type ReschedulePayload = Extract<ActionPayload, { kind: 'RESCHEDULE' }>;

/**
 * Appointment workflow. The database is the source of truth:
 *  - prepare* validates and stores a confirmation (see `Confirmations`);
 *  - confirm executes the action in one transaction using conditional updates,
 *    so concurrent requests for the same slot cannot both succeed;
 *  - a partial unique index and an exclusion constraint back this up in SQL.
 * No method trusts identifiers without re-reading the rows they point to, and
 * every query is scoped to the caller's user id.
 */
export class BookingService {
  private readonly confirmations: Confirmations;

  constructor(
    private readonly db: Database,
    private readonly clock: Clock = systemClock,
  ) {
    this.confirmations = new Confirmations(
      db,
      'healthcare',
      BOOKING_POLICY.confirmationTtlMinutes,
      clock,
    );
  }

  // -------------------------------------------------------------------------
  // Prepare
  // -------------------------------------------------------------------------

  async prepareBooking(
    userId: string,
    slotId: string,
    conversationId?: string,
  ): Promise<ConfirmationSummary> {
    const now = this.clock.now();
    const slot = await this.db.appointmentSlot.findUnique({
      where: { id: slotId },
      include: { provider: { include: { specialty: true, clinic: true } } },
    });
    if (!slot) throw new DomainError('NOT_FOUND', 'Slot not found');
    this.assertSlotBookable(slot, now);
    await this.assertUserCanHold(this.db, userId, slot.startsAt, slot.endsAt, now);

    const { token, expiresAt } = await this.confirmations.create<ActionPayload>(
      userId,
      { kind: 'BOOK', slotId },
      conversationId,
    );
    return {
      kind: 'BOOK',
      token,
      expiresAt: expiresAt.toISOString(),
      provider: {
        id: slot.provider.id,
        fullName: slot.provider.fullName,
        title: slot.provider.title,
      },
      specialty: { nameVi: slot.provider.specialty.nameVi, nameEn: slot.provider.specialty.nameEn },
      clinic: { name: slot.provider.clinic.name, address: slot.provider.clinic.address },
      slot: toSlotView(slot),
      previousSlot: null,
      appointmentId: null,
      referenceCode: null,
      consultationFeeVnd: slot.provider.consultationFeeVnd,
      patientName: null,
    };
  }

  async prepareCancellation(
    userId: string,
    appointmentId: string,
    conversationId?: string,
  ): Promise<ConfirmationSummary> {
    const now = this.clock.now();
    const appointment = await this.getOwnedAppointmentRow(userId, appointmentId);
    this.assertChangeable(appointment, now);
    const { token, expiresAt } = await this.confirmations.create<ActionPayload>(
      userId,
      { kind: 'CANCEL', appointmentId },
      conversationId,
    );
    return this.summaryForExisting('CANCEL', token, expiresAt, appointment, null);
  }

  async prepareReschedule(
    userId: string,
    appointmentId: string,
    newSlotId: string,
    conversationId?: string,
  ): Promise<ConfirmationSummary> {
    const now = this.clock.now();
    const appointment = await this.getOwnedAppointmentRow(userId, appointmentId);
    this.assertChangeable(appointment, now);
    const newSlot = await this.db.appointmentSlot.findUnique({ where: { id: newSlotId } });
    if (!newSlot) throw new DomainError('NOT_FOUND', 'Slot not found');
    if (newSlot.providerId !== appointment.providerId) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Rescheduling keeps the same provider; pick one of their slots',
      );
    }
    this.assertSlotBookable(newSlot, now);
    await this.assertUserCanHold(
      this.db,
      userId,
      newSlot.startsAt,
      newSlot.endsAt,
      now,
      appointment.id,
    );
    const { token, expiresAt } = await this.confirmations.create<ActionPayload>(
      userId,
      { kind: 'RESCHEDULE', appointmentId, newSlotId },
      conversationId,
    );
    return this.summaryForExisting(
      'RESCHEDULE',
      token,
      expiresAt,
      appointment,
      toSlotView(newSlot),
    );
  }

  // -------------------------------------------------------------------------
  // Confirm
  // -------------------------------------------------------------------------

  async confirm(
    userId: string,
    token: string,
    patientNameInput?: string,
  ): Promise<ConfirmActionResult> {
    let patientName = '';
    try {
      const { payload, resultId, replayed } = await this.confirmations.confirm<ActionPayload>(
        userId,
        token,
        {
          payload: ActionPayloadSchema,
          validate(payload) {
            if (payload.kind !== 'BOOK') return;
            const parsed = PatientNameSchema.safeParse(patientNameInput ?? '');
            if (!parsed.success)
              throw new DomainError(
                'PATIENT_NAME_REQUIRED',
                'Enter a (fictional) patient name to confirm',
              );
            patientName = parsed.data;
          },
          execute: (tx, payload, actionId, now) => {
            switch (payload.kind) {
              case 'BOOK':
                return this.executeBook(tx, userId, payload, actionId, patientName, now);
              case 'CANCEL':
                return this.executeCancel(tx, userId, payload, now);
              case 'RESCHEDULE':
                return this.executeReschedule(tx, userId, payload, actionId, now);
            }
          },
        },
      );
      return {
        kind: payload.kind,
        appointment: await this.getAppointment(userId, resultId),
        replayed,
      };
    } catch (error) {
      if (isExclusionViolation(error)) {
        throw new DomainError(
          'APPOINTMENT_OVERLAP',
          'You already have an appointment at an overlapping time',
        );
      }
      if (isUniqueViolation(error)) {
        throw new DomainError('SLOT_UNAVAILABLE', 'This slot has just been booked by someone else');
      }
      throw error;
    }
  }

  /** Dismiss a prepared action, so that its token cannot be used later. */
  async cancelConfirmation(userId: string, token: string): Promise<void> {
    await this.confirmations.cancel(userId, token);
  }

  private async executeBook(
    tx: Tx,
    userId: string,
    payload: BookPayload,
    idempotencyKey: string,
    patientName: string,
    now: Date,
  ): Promise<string> {
    const earliest = earliestBookableStart(now);
    // Conditional update: succeeds for exactly one transaction per slot.
    const taken = await tx.appointmentSlot.updateMany({
      where: { id: payload.slotId, status: 'AVAILABLE', startsAt: { gte: earliest } },
      data: { status: 'BOOKED', version: { increment: 1 } },
    });
    if (taken.count === 0) {
      const slot = await tx.appointmentSlot.findUnique({ where: { id: payload.slotId } });
      if (slot && slot.startsAt < earliest)
        throw new DomainError('SLOT_TOO_SOON', 'This slot is no longer bookable');
      throw new DomainError('SLOT_UNAVAILABLE', 'This slot has just been booked by someone else');
    }
    const slot = await tx.appointmentSlot.findUniqueOrThrow({ where: { id: payload.slotId } });
    await this.assertUserCanHold(tx, userId, slot.startsAt, slot.endsAt, now);
    const created = await tx.appointment.create({
      data: {
        id: randomUUID(),
        referenceCode: randomReference('CG', 6),
        userId,
        providerId: slot.providerId,
        slotId: slot.id,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        patientName,
        idempotencyKey,
      },
    });
    return created.id;
  }

  private async executeCancel(
    tx: Tx,
    userId: string,
    payload: CancelPayload,
    now: Date,
  ): Promise<string> {
    const updated = await tx.appointment.updateMany({
      where: {
        id: payload.appointmentId,
        userId,
        status: 'CONFIRMED',
        startsAt: { gte: earliestChangeableStart(now) },
      },
      data: { status: 'CANCELLED', cancelledAt: now },
    });
    if (updated.count === 0) await this.explainUnchangeable(tx, userId, payload.appointmentId, now);
    const appointment = await tx.appointment.findUniqueOrThrow({
      where: { id: payload.appointmentId },
    });
    await tx.appointmentSlot.updateMany({
      where: { id: appointment.slotId, status: 'BOOKED' },
      data: { status: 'AVAILABLE', version: { increment: 1 } },
    });
    return appointment.id;
  }

  private async executeReschedule(
    tx: Tx,
    userId: string,
    payload: ReschedulePayload,
    idempotencyKey: string,
    now: Date,
  ): Promise<string> {
    const earliest = earliestBookableStart(now);
    // 1. Retire the old appointment first so the overlap constraint does not
    //    see two confirmed appointments for this user.
    const retired = await tx.appointment.updateMany({
      where: {
        id: payload.appointmentId,
        userId,
        status: 'CONFIRMED',
        startsAt: { gte: earliestChangeableStart(now) },
      },
      data: { status: 'RESCHEDULED' },
    });
    if (retired.count === 0) await this.explainUnchangeable(tx, userId, payload.appointmentId, now);
    const old = await tx.appointment.findUniqueOrThrow({ where: { id: payload.appointmentId } });

    // 2. Take the new slot.
    const taken = await tx.appointmentSlot.updateMany({
      where: {
        id: payload.newSlotId,
        providerId: old.providerId,
        status: 'AVAILABLE',
        startsAt: { gte: earliest },
      },
      data: { status: 'BOOKED', version: { increment: 1 } },
    });
    if (taken.count === 0)
      throw new DomainError('SLOT_UNAVAILABLE', 'The new slot is no longer available');
    const slot = await tx.appointmentSlot.findUniqueOrThrow({ where: { id: payload.newSlotId } });

    // 3. Release the old slot and create the replacement appointment.
    await tx.appointmentSlot.updateMany({
      where: { id: old.slotId, status: 'BOOKED' },
      data: { status: 'AVAILABLE', version: { increment: 1 } },
    });
    const created = await tx.appointment.create({
      data: {
        id: randomUUID(),
        referenceCode: randomReference('CG', 6),
        userId,
        providerId: old.providerId,
        slotId: slot.id,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        patientName: old.patientName,
        idempotencyKey,
        rescheduledFromId: old.id,
      },
    });
    return created.id;
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  async listAppointments(
    userId: string,
    scope: 'upcoming' | 'past' | 'all' = 'all',
  ): Promise<AppointmentView[]> {
    const now = this.clock.now();
    const where: Prisma.AppointmentWhereInput = { userId };
    if (scope === 'upcoming') Object.assign(where, { status: 'CONFIRMED', startsAt: { gt: now } });
    if (scope === 'past')
      Object.assign(where, { OR: [{ startsAt: { lte: now } }, { status: { not: 'CONFIRMED' } }] });
    const rows = await this.db.appointment.findMany({
      where,
      include: appointmentInclude,
      orderBy: { startsAt: scope === 'past' ? 'desc' : 'asc' },
      take: 100,
    });
    return rows.map(toAppointmentView);
  }

  async getAppointment(userId: string, appointmentId: string): Promise<AppointmentView> {
    return toAppointmentView(await this.getOwnedAppointmentRow(userId, appointmentId));
  }

  // -------------------------------------------------------------------------
  // Rules
  // -------------------------------------------------------------------------

  private async getOwnedAppointmentRow(userId: string, appointmentId: string) {
    const row = await this.db.appointment.findFirst({
      where: { id: appointmentId, userId },
      include: appointmentInclude,
    });
    if (!row) throw new DomainError('NOT_FOUND', 'Appointment not found');
    return row;
  }

  private assertSlotBookable(slot: { status: string; startsAt: Date }, now: Date): void {
    if (slot.startsAt < earliestBookableStart(now))
      throw new DomainError('SLOT_TOO_SOON', 'This slot is no longer bookable');
    if (slot.status !== 'AVAILABLE')
      throw new DomainError('SLOT_UNAVAILABLE', 'This slot is not available');
  }

  private assertChangeable(appointment: { status: string; startsAt: Date }, now: Date): void {
    if (appointment.status !== 'CONFIRMED')
      throw new DomainError('APPOINTMENT_NOT_ACTIVE', 'This appointment is not active');
    if (!isChangeWindowOpen(appointment.startsAt, now)) {
      throw new DomainError(
        'CHANGE_WINDOW_CLOSED',
        `Changes close ${BOOKING_POLICY.changeCutoffMinutes} minutes before the appointment`,
      );
    }
  }

  private async explainUnchangeable(
    tx: Tx,
    userId: string,
    appointmentId: string,
    now: Date,
  ): Promise<never> {
    const row = await tx.appointment.findFirst({ where: { id: appointmentId, userId } });
    if (!row) throw new DomainError('NOT_FOUND', 'Appointment not found');
    this.assertChangeable(row, now);
    throw new DomainError('APPOINTMENT_NOT_ACTIVE', 'This appointment can no longer be changed');
  }

  private async assertUserCanHold(
    db: Tx | Database,
    userId: string,
    startsAt: Date,
    endsAt: Date,
    now: Date,
    excludeAppointmentId?: string,
  ): Promise<void> {
    const active = await db.appointment.findMany({
      where: {
        userId,
        status: 'CONFIRMED',
        startsAt: { gt: now },
        ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
      },
      select: { startsAt: true, endsAt: true },
    });
    if (active.some((a) => a.startsAt < endsAt && a.endsAt > startsAt)) {
      throw new DomainError(
        'APPOINTMENT_OVERLAP',
        'You already have an appointment at an overlapping time',
      );
    }
    if (active.length >= BOOKING_POLICY.maxUpcomingAppointments) {
      throw new DomainError(
        'APPOINTMENT_LIMIT',
        `A demo user can hold at most ${BOOKING_POLICY.maxUpcomingAppointments} upcoming appointments`,
      );
    }
  }

  private summaryForExisting(
    kind: PendingActionKind,
    token: string,
    expiresAt: Date,
    appointment: Awaited<ReturnType<BookingService['getOwnedAppointmentRow']>>,
    newSlot: ReturnType<typeof toSlotView> | null,
  ): ConfirmationSummary {
    const current = toSlotView(appointment.slot);
    return {
      kind,
      token,
      expiresAt: expiresAt.toISOString(),
      provider: {
        id: appointment.provider.id,
        fullName: appointment.provider.fullName,
        title: appointment.provider.title,
      },
      specialty: {
        nameVi: appointment.provider.specialty.nameVi,
        nameEn: appointment.provider.specialty.nameEn,
      },
      clinic: {
        name: appointment.provider.clinic.name,
        address: appointment.provider.clinic.address,
      },
      slot: newSlot ?? current,
      previousSlot: newSlot ? current : null,
      appointmentId: appointment.id,
      referenceCode: appointment.referenceCode,
      consultationFeeVnd: appointment.provider.consultationFeeVnd,
      patientName: appointment.patientName,
    };
  }
}

export class DemoUserService {
  constructor(private readonly db: Database) {}

  async ensure(userId: string): Promise<void> {
    await this.db.demoUser.upsert({
      where: { id: userId },
      create: { id: userId },
      update: { lastSeenAt: new Date() },
    });
  }
}
