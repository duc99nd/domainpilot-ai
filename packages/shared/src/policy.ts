/**
 * Demo booking policy. The knowledge-base policy documents describe exactly
 * these rules, and the booking service enforces them; keep both in sync.
 */
export const BOOKING_POLICY = {
  /** Slots are published this many days ahead. */
  horizonDays: 14,
  /** A slot cannot be booked if it starts sooner than this. */
  bookingLeadMinutes: 60,
  /** Cancelling or rescheduling closes this long before the start time. */
  changeCutoffMinutes: 120,
  /** A prepared confirmation expires after this many minutes. */
  confirmationTtlMinutes: 10,
  /** Upcoming confirmed appointments a single demo user may hold. */
  maxUpcomingAppointments: 3,
} as const;

const MINUTE_MS = 60_000;

/**
 * Last instant at which an appointment can still be cancelled or rescheduled.
 * The instant itself is allowed: the knowledge base says that a 10:00
 * appointment can be cancelled up to and including 08:00.
 */
export function changeDeadline(startsAt: Date): Date {
  return new Date(startsAt.getTime() - BOOKING_POLICY.changeCutoffMinutes * MINUTE_MS);
}

export function isChangeWindowOpen(startsAt: Date, now: Date): boolean {
  return now.getTime() <= changeDeadline(startsAt).getTime();
}

/**
 * The same rule for SQL filters: an appointment is changeable at `now` when
 * `startsAt >= earliestChangeableStart(now)`.
 */
export function earliestChangeableStart(now: Date): Date {
  return new Date(now.getTime() + BOOKING_POLICY.changeCutoffMinutes * MINUTE_MS);
}

/** A slot is bookable at `now` when `startsAt >= earliestBookableStart(now)`. */
export function earliestBookableStart(now: Date): Date {
  return new Date(now.getTime() + BOOKING_POLICY.bookingLeadMinutes * MINUTE_MS);
}
