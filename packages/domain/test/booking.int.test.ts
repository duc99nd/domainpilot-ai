import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@careguide/database';
import { BookingService, DomainError } from '../src/index.js';
import { freeSlot, newUser, testDb } from './helpers.js';

let db: Database;
let booking: BookingService;

beforeAll(() => {
  db = testDb();
  booking = new BookingService(db);
});
afterAll(async () => db.$disconnect());

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof DomainError && error.code === code,
  );
}

describe('booking workflow', () => {
  it('prepares, confirms and lists an appointment', async () => {
    const user = await newUser(db);
    const slot = await freeSlot(db, 30, 0);
    const summary = await booking.prepareBooking(user, slot.id);
    expect(summary.kind).toBe('BOOK');
    expect(summary.token.length).toBeGreaterThan(30);

    // Nothing is booked before confirmation.
    expect((await db.appointmentSlot.findUniqueOrThrow({ where: { id: slot.id } })).status).toBe(
      'AVAILABLE',
    );

    const result = await booking.confirm(user, summary.token, 'Nguyễn Văn Demo');
    expect(result.replayed).toBe(false);
    expect(result.appointment.status).toBe('CONFIRMED');
    expect(result.appointment.referenceCode).toMatch(/^CG-[A-Z0-9]{6}$/);
    expect((await db.appointmentSlot.findUniqueOrThrow({ where: { id: slot.id } })).status).toBe(
      'BOOKED',
    );

    const upcoming = await booking.listAppointments(user, 'upcoming');
    expect(upcoming.map((a) => a.id)).toContain(result.appointment.id);
  });

  it('is idempotent: confirming the same token twice returns the same appointment', async () => {
    const user = await newUser(db);
    const slot = await freeSlot(db, 30, 1);
    const { token } = await booking.prepareBooking(user, slot.id);
    const first = await booking.confirm(user, token, 'Trần Thị Demo');
    const second = await booking.confirm(user, token, 'Trần Thị Demo');
    expect(second.replayed).toBe(true);
    expect(second.appointment.id).toBe(first.appointment.id);
    expect(await db.appointment.count({ where: { slotId: slot.id, status: 'CONFIRMED' } })).toBe(1);
  });

  it('lets exactly one of many concurrent users book the same slot', async () => {
    const slot = await freeSlot(db, 30, 2);
    const users = await Promise.all(Array.from({ length: 8 }, () => newUser(db)));
    const tokens = await Promise.all(users.map((u) => booking.prepareBooking(u, slot.id)));
    const results = await Promise.allSettled(
      users.map((u, i) => booking.confirm(u, tokens[i]!.token, 'Lê Văn Demo')),
    );
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(7);
    for (const r of rejected) expect((r.reason as DomainError).code).toBe('SLOT_UNAVAILABLE');
    expect(await db.appointment.count({ where: { slotId: slot.id, status: 'CONFIRMED' } })).toBe(1);
  });

  it('handles concurrent confirmations of the same token without double booking', async () => {
    const user = await newUser(db);
    const slot = await freeSlot(db, 30, 3);
    const { token } = await booking.prepareBooking(user, slot.id);
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => booking.confirm(user, token, 'Demo User')),
    );
    const ok = results.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<BookingService['confirm']>>> =>
        r.status === 'fulfilled',
    );
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map((r) => r.value.appointment.id)).size).toBe(1);
    expect(await db.appointment.count({ where: { slotId: slot.id, status: 'CONFIRMED' } })).toBe(1);
  });

  it('rejects tokens owned by another user (no cross-session access)', async () => {
    const owner = await newUser(db);
    const attacker = await newUser(db);
    const slot = await freeSlot(db, 30, 4);
    const { token } = await booking.prepareBooking(owner, slot.id);
    await expectCode(booking.confirm(attacker, token, 'Attacker'), 'CONFIRMATION_INVALID');
    await expectCode(booking.confirm(attacker, 'x'.repeat(43), 'Attacker'), 'CONFIRMATION_INVALID');
  });

  it('treats a stored action that it does not understand like an unknown token', async () => {
    const user = await newUser(db);
    const slot = await freeSlot(db, 30, 5);
    const { token } = await booking.prepareBooking(user, slot.id);
    await db.pendingAction.updateMany({
      where: { userId: user },
      data: { payload: { kind: 'BOOK', slot: slot.id } },
    });
    await expectCode(booking.confirm(user, token, 'Demo User'), 'CONFIRMATION_INVALID');
  });

  it('rejects expired confirmations', async () => {
    const user = await newUser(db);
    const slot = await freeSlot(db, 30, 5);
    const { token } = await booking.prepareBooking(user, slot.id);
    const later = new BookingService(db, { now: () => new Date(Date.now() + 11 * 60_000) });
    await expectCode(later.confirm(user, token, 'Demo User'), 'CONFIRMATION_EXPIRED');
  });

  it('requires a valid patient name', async () => {
    const user = await newUser(db);
    const slot = await freeSlot(db, 30, 6);
    const { token } = await booking.prepareBooking(user, slot.id);
    await expectCode(booking.confirm(user, token, '<script>'), 'PATIENT_NAME_REQUIRED');
    await expectCode(booking.confirm(user, token), 'PATIENT_NAME_REQUIRED');
  });

  it('rejects slots that start within the booking lead time', async () => {
    const user = await newUser(db);
    const soon = await db.appointmentSlot.findFirst({
      where: {
        status: 'AVAILABLE',
        startsAt: { gt: new Date(), lt: new Date(Date.now() + 60 * 60_000) },
      },
    });
    if (soon) await expectCode(booking.prepareBooking(user, soon.id), 'SLOT_TOO_SOON');
    // Also enforced at confirmation time: a clock 30 days later sees every slot as past.
    const slot = await freeSlot(db, 30, 7);
    const { token } = await booking.prepareBooking(user, slot.id);
    const late = new BookingService(db, {
      now: () => new Date(slot.startsAt.getTime() - 5 * 60_000),
    });
    await expectCode(late.confirm(user, token, 'Demo User'), 'CONFIRMATION_EXPIRED');
  });

  it('prevents overlapping appointments for one user', async () => {
    const user = await newUser(db);
    const first = await freeSlot(db, 30, 8);
    const sameTime = await db.appointmentSlot.findFirstOrThrow({
      where: {
        status: 'AVAILABLE',
        startsAt: first.startsAt,
        providerId: { not: first.providerId },
      },
    });
    const a = await booking.prepareBooking(user, first.id);
    const b = await booking.prepareBooking(user, sameTime.id);
    await booking.confirm(user, a.token, 'Demo User');
    await expectCode(booking.confirm(user, b.token, 'Demo User'), 'APPOINTMENT_OVERLAP');
  });

  it('cancels with confirmation and releases the slot', async () => {
    const user = await newUser(db);
    const slot = await freeSlot(db, 30, 9);
    const booked = await booking.confirm(
      user,
      (await booking.prepareBooking(user, slot.id)).token,
      'Demo User',
    );
    const cancel = await booking.prepareCancellation(user, booked.appointment.id);
    expect(cancel.kind).toBe('CANCEL');
    // Preparing does not cancel.
    expect((await booking.getAppointment(user, booked.appointment.id)).status).toBe('CONFIRMED');
    const result = await booking.confirm(user, cancel.token);
    expect(result.appointment.status).toBe('CANCELLED');
    expect((await db.appointmentSlot.findUniqueOrThrow({ where: { id: slot.id } })).status).toBe(
      'AVAILABLE',
    );
    await expectCode(
      booking.prepareCancellation(user, booked.appointment.id),
      'APPOINTMENT_NOT_ACTIVE',
    );
  });

  it('does not let another user cancel or view an appointment', async () => {
    const owner = await newUser(db);
    const other = await newUser(db);
    const slot = await freeSlot(db, 30, 10);
    const booked = await booking.confirm(
      owner,
      (await booking.prepareBooking(owner, slot.id)).token,
      'Demo User',
    );
    await expectCode(booking.prepareCancellation(other, booked.appointment.id), 'NOT_FOUND');
    await expectCode(booking.getAppointment(other, booked.appointment.id), 'NOT_FOUND');
    expect(await booking.listAppointments(other)).toHaveLength(0);
  });

  it('reschedules in one transaction: old slot released, new slot booked', async () => {
    const user = await newUser(db);
    const slot = await freeSlot(db, 30, 11);
    const booked = await booking.confirm(
      user,
      (await booking.prepareBooking(user, slot.id)).token,
      'Demo User',
    );
    const target = await db.appointmentSlot.findFirstOrThrow({
      where: { providerId: slot.providerId, status: 'AVAILABLE', startsAt: { gt: slot.startsAt } },
      orderBy: { startsAt: 'asc' },
    });
    const prepared = await booking.prepareReschedule(user, booked.appointment.id, target.id);
    expect(prepared.previousSlot?.id).toBe(slot.id);
    const result = await booking.confirm(user, prepared.token);
    expect(result.appointment.status).toBe('CONFIRMED');
    expect(result.appointment.startsAt).toBe(target.startsAt.toISOString());
    expect((await booking.getAppointment(user, booked.appointment.id)).status).toBe('RESCHEDULED');
    expect((await db.appointmentSlot.findUniqueOrThrow({ where: { id: slot.id } })).status).toBe(
      'AVAILABLE',
    );
    expect((await db.appointmentSlot.findUniqueOrThrow({ where: { id: target.id } })).status).toBe(
      'BOOKED',
    );
  });

  it('enforces the per-user limit of upcoming appointments', async () => {
    const user = await newUser(db);
    const slots = await db.appointmentSlot.findMany({
      where: { status: 'AVAILABLE', startsAt: { gt: new Date(Date.now() + 48 * 3_600_000) } },
      orderBy: { startsAt: 'desc' },
      distinct: ['startsAt'],
      take: 4,
    });
    for (const slot of slots.slice(0, 3)) {
      await booking.confirm(user, (await booking.prepareBooking(user, slot.id)).token, 'Demo User');
    }
    await expectCode(booking.prepareBooking(user, slots[3]!.id), 'APPOINTMENT_LIMIT');
  });

  it('backs the rules with database constraints', async () => {
    const user = await newUser(db);
    const slot = await freeSlot(db, 30, 12);
    const booked = await booking.confirm(
      user,
      (await booking.prepareBooking(user, slot.id)).token,
      'Demo User',
    );
    const other = await newUser(db);
    // Bypass the service: the partial unique index still rejects a second confirmed appointment on the slot.
    await expect(
      db.appointment.create({
        data: {
          id: crypto.randomUUID(),
          referenceCode: 'CG-TEST01',
          userId: other,
          providerId: slot.providerId,
          slotId: slot.id,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          patientName: 'Bypass',
          idempotencyKey: 'bypass',
        },
      }),
    ).rejects.toThrow();
    expect(booked.appointment.status).toBe('CONFIRMED');
  });
});
