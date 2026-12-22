/**
 * Manual run of the daily upkeep (free slots, deletion after RETENTION_DAYS, default 30).
 * The API does the same once a day by itself.
 */
import { createPrismaClient } from './client.js';
import { loadRootEnv } from './env.js';
import { maintainDemo } from './maintenance.js';

loadRootEnv();
const retentionDays = Number(process.env['RETENTION_DAYS'] || 30);
if (!Number.isInteger(retentionDays) || retentionDays < 1)
  throw new Error('RETENTION_DAYS must be a whole number of days');
const db = createPrismaClient();
try {
  const report = await maintainDemo(db, { retentionDays, force: true });
  console.info(report ? 'Upkeep complete' : 'Another process is doing it right now', report ?? '');
} finally {
  await db.$disconnect();
}
