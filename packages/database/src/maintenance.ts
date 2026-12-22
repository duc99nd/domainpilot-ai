import { addDays, localDateTimeToUtc, toLocalDate } from '@careguide/shared';
import { PROVIDERS } from './catalog/index.js';
import type { PrismaClient } from './generated/prisma/client.js';
import { generateSlotsForProvider } from './seed-lib.js';

/** Any fixed number: processes that use the same one do not run the task at the same time. */
const LOCK = 7_310_422;
const DAY = 86_400_000;
/** Rows about payments outlive the calendar month that they are counted in. */
const LEDGER_DAYS = 62;
/** Users removed per run. The rest follows on the next day. */
const MAX_USERS = 2000;

export interface MaintenanceReport {
  slotsCreated: number;
  slotsRemoved: number;
  conversations: number;
  users: number;
  ledgerRows: number;
}

/**
 * Daily upkeep of the demo: free slots for the next 14 days, and deletion of what is older
 * than the promised 30 days. Safe to repeat and to run in several processes. Existing slots
 * and bookings are never changed. Returns null when it already ran today or runs elsewhere.
 */
export async function maintainDemo(
  db: PrismaClient,
  options: { now?: Date; retentionDays?: number; force?: boolean } = {},
): Promise<MaintenanceReport | null> {
  const now = options.now ?? new Date();
  const today = toLocalDate(now);
  const cutoff = new Date(now.getTime() - (options.retentionDays ?? 30) * DAY);
  const ledgerCutoff = new Date(now.getTime() - LEDGER_DAYS * DAY);
  const slots = PROVIDERS.flatMap((provider) => generateSlotsForProvider(provider, today));

  return db.$transaction(
    async (tx) => {
      const [lock] = await tx.$queryRaw<[{ locked: boolean }]>`
        SELECT pg_try_advisory_xact_lock(${LOCK}::bigint) AS locked`;
      if (!lock.locked) return null;
      const startAt = localDateTimeToUtc(today, '00:00');
      const marker = { bucket: 'maintenance', startAt };
      if (!options.force && (await tx.rateWindow.count({ where: marker })) > 0) return null;

      const created = await tx.appointmentSlot.createMany({ data: slots, skipDuplicates: true });

      const conversations = await tx.conversation.deleteMany({
        where: { updatedAt: { lt: cutoff } },
      });
      await tx.pendingAction.deleteMany({ where: { createdAt: { lt: cutoff } } });
      await tx.toolExecution.deleteMany({ where: { createdAt: { lt: cutoff } } });
      const stale = await tx.demoUser.findMany({
        where: { lastSeenAt: { lt: cutoff } },
        select: { id: true },
        take: MAX_USERS,
      });
      const userId = { in: stale.map((u) => u.id) };
      // Release future slots held by stale users before deleting their appointments.
      const held = await tx.appointment.findMany({
        where: { userId, status: 'CONFIRMED' },
        select: { slotId: true },
      });
      await tx.appointmentSlot.updateMany({
        where: { id: { in: held.map((h) => h.slotId) } },
        data: { status: 'AVAILABLE', version: { increment: 1 } },
      });
      // Self-references (rescheduledFrom) must be cleared before deletion.
      await tx.appointment.updateMany({ where: { userId }, data: { rescheduledFromId: null } });
      await tx.appointment.deleteMany({ where: { userId } });
      await tx.conversation.deleteMany({ where: { userId } });
      await tx.pendingAction.deleteMany({ where: { userId } });
      const users = await tx.demoUser.deleteMany({ where: { id: userId } });
      const removed = await tx.appointmentSlot.deleteMany({
        where: { startsAt: { lt: cutoff }, appointments: { none: {} } },
      });

      const ledger = await Promise.all([
        tx.rateWindow.deleteMany({ where: { endsAt: { lt: now } } }),
        tx.aiDispatch.deleteMany({ where: { createdAt: { lt: ledgerCutoff } } }),
        tx.aiTurn.deleteMany({ where: { startedAt: { lt: ledgerCutoff } } }),
        tx.aiInvitation.deleteMany({
          where: { createdAt: { lt: ledgerCutoff }, expiresAt: { lt: ledgerCutoff } },
        }),
      ]);
      // Written last: a run that fails is repeated.
      const endsAt = localDateTimeToUtc(addDays(today, 2), '00:00');
      await tx.rateWindow.upsert({
        where: { bucket_startAt: marker },
        create: { ...marker, endsAt, count: 1 },
        update: { count: { increment: 1 } },
      });
      return {
        slotsCreated: created.count,
        slotsRemoved: removed.count,
        conversations: conversations.count,
        users: users.count,
        ledgerRows: ledger.reduce((sum, r) => sum + r.count, 0),
      };
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}
