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
