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
