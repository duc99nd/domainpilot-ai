import { createPrismaClient } from './client.js';
import { loadRootEnv } from './env.js';
import { seedDatabase } from './seed-lib.js';

loadRootEnv();
const db = createPrismaClient();
try {
  const summary = await seedDatabase(db);
  console.info('Seed complete', summary);
} finally {
  await db.$disconnect();
}
