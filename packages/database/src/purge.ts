/**
 * Demo data retention job: deletes conversations, pending actions, tool logs and
 * demo users that have been inactive for RETENTION_DAYS (default 30).
 */
import { createPrismaClient } from './client.js';
import { loadRootEnv } from './env.js';

loadRootEnv();
const days = Number(process.env['RETENTION_DAYS'] ?? 30);
const cutoff = new Date(Date.now() - days * 86_400_000);
const db = createPrismaClient();
try {
  const conversations = await db.conversation.deleteMany({ where: { updatedAt: { lt: cutoff } } });
  const actions = await db.pendingAction.deleteMany({ where: { createdAt: { lt: cutoff } } });
  const tools = await db.toolExecution.deleteMany({ where: { createdAt: { lt: cutoff } } });
  const staleUsers = await db.demoUser.findMany({
    where: { lastSeenAt: { lt: cutoff } },
    select: { id: true },
  });
  const userIds = staleUsers.map((u) => u.id);
  // Release future slots held by stale users before deleting their appointments.
  const held = await db.appointment.findMany({
    where: { userId: { in: userIds }, status: 'CONFIRMED' },
    select: { slotId: true },
  });
  await db.appointmentSlot.updateMany({
    where: { id: { in: held.map((h) => h.slotId) } },
    data: { status: 'AVAILABLE', version: { increment: 1 } },
  });
  // Self-references (rescheduledFrom) must be cleared before deletion.
  await db.appointment.updateMany({
    where: { userId: { in: userIds } },
    data: { rescheduledFromId: null },
  });
  const appointments = await db.appointment.deleteMany({ where: { userId: { in: userIds } } });
  await db.conversation.deleteMany({ where: { userId: { in: userIds } } });
  await db.pendingAction.deleteMany({ where: { userId: { in: userIds } } });
  const users = await db.demoUser.deleteMany({ where: { id: { in: userIds } } });
  console.info('Retention purge complete', {
    cutoff: cutoff.toISOString(),
    conversations: conversations.count,
    pendingActions: actions.count,
    toolExecutions: tools.count,
    appointments: appointments.count,
    users: users.count,
  });
} finally {
  await db.$disconnect();
}
