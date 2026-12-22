import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
import { DomainError, isExclusionViolation, isUniqueViolation } from './errors.js';
import { appointmentInclude, toAppointmentView, toSlotView } from './mappers.js';

type Tx = Prisma.TransactionClient;

interface BookPayload {
  kind: 'BOOK';
  slotId: string;
}
interface CancelPayload {
  kind: 'CANCEL';
  appointmentId: string;
}
interface ReschedulePayload {
  kind: 'RESCHEDULE';
  appointmentId: string;
  newSlotId: string;
}
type ActionPayload = (BookPayload | CancelPayload | ReschedulePayload) & {
  /** Set when the action has been executed; enables idempotent replays. */
  resultAppointmentId?: string;
};

const REFERENCE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function newReferenceCode(): string {
  const bytes = randomBytes(6);
  let code = '';
  for (const byte of bytes) code += REFERENCE_ALPHABET[byte % REFERENCE_ALPHABET.length];
  return `CG-${code}`;
}

export interface Clock {
  now(): Date;
}
const systemClock: Clock = { now: () => new Date() };

/**
 * Appointment workflow. The database is the source of truth:
 *  - prepare* validates and stores a short-lived, single-use confirmation whose
 *    token is returned once and only its SHA-256 hash is persisted;
 *  - confirm executes the action in one transaction using conditional updates,
 *    so concurrent requests for the same slot cannot both succeed;
 *  - confirmations of one user run one after another (row lock on the user), so
 *    the upcoming-appointment limit also holds under concurrency;
 *  - a partial unique index and an exclusion constraint back this up in SQL.
 * No method trusts identifiers without re-reading the rows they point to, and
 * every query is scoped to the caller's user id.
 */
export class BookingService {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock = systemClock,
  ) {}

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

    const { token, expiresAt } = await this.createPendingAction(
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
    const { token, expiresAt } = await this.createPendingAction(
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
    const { token, expiresAt } = await this.createPendingAction(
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
    const now = this.clock.now();
    const action = await this.db.pendingAction.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    // A token owned by someone else is indistinguishable from an unknown one.
    if (!action || action.userId !== userId)
      throw new DomainError('CONFIRMATION_INVALID', 'Confirmation not found');
    const payload = action.payload as unknown as ActionPayload;

    if (action.consumedAt) return this.replay(userId, action.kind, payload);
    if (action.expiresAt <= now)
      throw new DomainError('CONFIRMATION_EXPIRED', 'This confirmation has expired');

    let patientName: string | undefined;
    if (payload.kind === 'BOOK') {
      const parsed = PatientNameSchema.safeParse(patientNameInput ?? '');
      if (!parsed.success)
        throw new DomainError(
          'PATIENT_NAME_REQUIRED',
          'Enter a (fictional) patient name to confirm',
        );
      patientName = parsed.data;
    }

    try {
      const appointmentId = await this.db.$transaction(async (tx) => {
        await this.lockUser(tx, userId);
        // Claim the confirmation. Only one concurrent request can win this update.
        const claimed = await tx.pendingAction.updateMany({
          where: { id: action.id, consumedAt: null },
          data: { consumedAt: now },
        });
        if (claimed.count === 0) throw new ReplaySignal();

        let resultId: string;
        if (payload.kind === 'BOOK')
          resultId = await this.executeBook(tx, userId, payload, action.id, patientName!, now);
        else if (payload.kind === 'CANCEL')
          resultId = await this.executeCancel(tx, userId, payload, now);
        else resultId = await this.executeReschedule(tx, userId, payload, action.id, now);

        await tx.pendingAction.update({
          where: { id: action.id },
          data: { payload: { ...payload, resultAppointmentId: resultId } },
        });
        return resultId;
      });
      return {
        kind: action.kind,
        appointment: await this.getAppointment(userId, appointmentId),
        replayed: false,
      };
    } catch (error) {
      if (error instanceof ReplaySignal) {
        const fresh = await this.db.pendingAction.findUniqueOrThrow({ where: { id: action.id } });
        return this.replay(userId, fresh.kind, fresh.payload as unknown as ActionPayload);
      }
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

  private async replay(
    userId: string,
    kind: PendingActionKind,
    payload: ActionPayload,
  ): Promise<ConfirmActionResult> {
    if (!payload.resultAppointmentId) {
      throw new DomainError('CONFIRMATION_USED', 'This confirmation is already being processed');
    }
    return {
      kind,
      appointment: await this.getAppointment(userId, payload.resultAppointmentId),
      replayed: true,
    };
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
        referenceCode: newReferenceCode(),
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
        referenceCode: newReferenceCode(),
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

  /**
   * Serialize all confirmations of one user. The per-user limit is a count over
   * several rows, so no unique or exclusion constraint can express it: without
   * this lock two transactions could both count two appointments and both add a
   * third. Under READ COMMITTED every statement after the lock sees what the
   * previous holder committed. NO KEY UPDATE does not block foreign-key checks,
   * so chat messages of the same user are unaffected; other users never wait.
   */
  private async lockUser(tx: Tx, userId: string): Promise<void> {
    await tx.$queryRaw`SELECT 1 FROM "demo_users" WHERE "id" = ${userId}::uuid FOR NO KEY UPDATE`;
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

  private async createPendingAction(
    userId: string,
    payload: BookPayload | CancelPayload | ReschedulePayload,
    conversationId?: string,
  ): Promise<{ token: string; expiresAt: Date }> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(
      this.clock.now().getTime() + BOOKING_POLICY.confirmationTtlMinutes * 60_000,
    );
    await this.db.pendingAction.create({
      data: {
        id: randomUUID(),
        userId,
        conversationId: conversationId ?? null,
        kind: payload.kind,
        payload: payload as unknown as Prisma.InputJsonValue,
        tokenHash: hashToken(token),
        expiresAt,
      },
    });
    return { token, expiresAt };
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

class ReplaySignal extends Error {}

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
