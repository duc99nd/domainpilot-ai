import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@careguide/database';
import { BookingService, DomainError } from '../src/index.js';
import { freeSlot, newUser, testDb } from './helpers.js';

const MINUTE = 60_000;

let db: Database;
let booking: BookingService;

beforeAll(() => {
  db = testDb();
  booking = new BookingService(db);
});
afterAll(async () => db.$disconnect());

/** A service whose clock is fixed, to test time rules at exact instants. */
const at = (time: number) => new BookingService(db, { now: () => new Date(time) });

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof DomainError && error.code === code,
  );
}

async function book(user: string, slotId: string) {
  const { token } = await booking.prepareBooking(user, slotId);
  return (await booking.confirm(user, token, 'Demo User')).appointment;
}

/** Slots with pairwise different start times, far from the slots other tests use. */
async function distinctSlots(count: number) {
  return db.appointmentSlot.findMany({
    where: { status: 'AVAILABLE', startsAt: { gt: new Date(Date.now() + 72 * 60 * MINUTE) } },
    orderBy: [{ startsAt: 'desc' }, { id: 'asc' }],
    distinct: ['startsAt'],
    take: count,
  });
}

describe('upcoming appointment limit under concurrency', () => {
  // The race is timing dependent, so repeat it with a fresh user each time.
  it.each([1, 2, 3, 4, 5])(
    'a user with two appointments confirming two different slots gets exactly one more (round %i)',
    async () => {
      const user = await newUser(db);
      const [a, b, c, d] = await distinctSlots(4);
      await book(user, a!.id);
      await book(user, b!.id);
      // Both confirmations are valid when prepared: the user holds two of three.
      const third = await booking.prepareBooking(user, c!.id);
      const fourth = await booking.prepareBooking(user, d!.id);

      const results = await Promise.allSettled([
        booking.confirm(user, third.token, 'Demo User'),
        booking.confirm(user, fourth.token, 'Demo User'),
      ]);

      const held = await db.appointment.count({ where: { userId: user, status: 'CONFIRMED' } });
      const codes = results.map((r) =>
        r.status === 'fulfilled' ? 'ok' : (r.reason as DomainError).code,
      );
      const slots = await db.appointmentSlot.findMany({ where: { id: { in: [c!.id, d!.id] } } });

      // Release the slots before asserting, so a failure does not starve later rounds.
      for (const x of await booking.listAppointments(user, 'upcoming')) {
        const cancel = await booking.prepareCancellation(user, x.id);
        await booking.confirm(user, cancel.token);
      }

      expect(held).toBe(3);
      expect(codes.sort()).toEqual(['APPOINTMENT_LIMIT', 'ok']);
      // The losing transaction rolled back completely: its slot is free again.
      expect(slots.filter((s) => s.status === 'BOOKED')).toHaveLength(1);
    },
  );

  it('lets the losing confirmation succeed later, once the user has room', async () => {
    const user = await newUser(db);
    const [a, b, c, d] = await distinctSlots(4);
    const first = await book(user, a!.id);
    await book(user, b!.id);
    const pending = await booking.prepareBooking(user, d!.id);
    await book(user, c!.id);
    await expectCode(booking.confirm(user, pending.token, 'Demo User'), 'APPOINTMENT_LIMIT');
    await booking.confirm(user, (await booking.prepareCancellation(user, first.id)).token);
    // The rejected attempt did not consume the confirmation.
    const result = await booking.confirm(user, pending.token, 'Demo User');
    expect(result.appointment.status).toBe('CONFIRMED');
  });
});

describe('cancel and reschedule cutoff', () => {
  async function appointment() {
    const user = await newUser(db);
    const slot = await freeSlot(db, 40, 0);
    const booked = await book(user, slot.id);
    const target = await db.appointmentSlot.findFirstOrThrow({
      where: {
        providerId: slot.providerId,
        status: 'AVAILABLE',
        startsAt: { gt: new Date(slot.startsAt.getTime() + 24 * 60 * MINUTE) },
      },
      orderBy: { startsAt: 'asc' },
    });
    return { user, booked, target, deadline: slot.startsAt.getTime() - 120 * MINUTE };
  }

  it('allows cancelling at exactly 120 minutes before the start', async () => {
    const { user, booked, deadline } = await appointment();
    const service = at(deadline);
    const { token } = await service.prepareCancellation(user, booked.id);
    expect((await service.confirm(user, token)).appointment.status).toBe('CANCELLED');
  });

  it('allows rescheduling at exactly 120 minutes before the start', async () => {
    const { user, booked, target, deadline } = await appointment();
    const service = at(deadline);
    const { token } = await service.prepareReschedule(user, booked.id, target.id);
    expect((await service.confirm(user, token)).appointment.status).toBe('CONFIRMED');
  });

  it('closes both one millisecond after the deadline', async () => {
    const { user, booked, target, deadline } = await appointment();
    const late = at(deadline + 1);
    await expectCode(late.prepareCancellation(user, booked.id), 'CHANGE_WINDOW_CLOSED');
    await expectCode(late.prepareReschedule(user, booked.id, target.id), 'CHANGE_WINDOW_CLOSED');
  });

  it('checks the deadline again when a prepared change is confirmed', async () => {
    const { user, booked, target, deadline } = await appointment();
    const early = at(deadline - 5 * MINUTE);
    const cancel = await early.prepareCancellation(user, booked.id);
    const move = await early.prepareReschedule(user, booked.id, target.id);
    const late = at(deadline + 1);
    await expectCode(late.confirm(user, cancel.token), 'CHANGE_WINDOW_CLOSED');
    await expectCode(late.confirm(user, move.token), 'CHANGE_WINDOW_CLOSED');
    expect((await booking.getAppointment(user, booked.id)).status).toBe('CONFIRMED');
  });
});
