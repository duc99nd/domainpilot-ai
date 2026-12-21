import { randomUUID } from 'node:crypto';
import { createPrismaClient, type Database } from '@careguide/database';

export function testDb(): Database {
  const url = process.env['TEST_DATABASE_URL'] ?? process.env['DATABASE_URL'];
  if (!url || !url.includes('_test')) throw new Error('Integration tests need TEST_DATABASE_URL');
  return createPrismaClient(url);
}

export async function newUser(db: Database): Promise<string> {
  const id = randomUUID();
  await db.demoUser.create({ data: { id } });
  return id;
}

/** An AVAILABLE slot at least `minHoursAhead` hours in the future, not used by other tests. */
export async function freeSlot(db: Database, minHoursAhead = 24, skip = 0) {
  return db.appointmentSlot.findFirstOrThrow({
    where: {
      status: 'AVAILABLE',
      startsAt: { gt: new Date(Date.now() + minHoursAhead * 3_600_000) },
    },
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    skip,
  });
}
