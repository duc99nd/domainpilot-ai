import type { PrismaClient } from './generated/prisma/client.js';

/** Last folder in prisma/migrations. A test compares the two. */
export const LATEST_MIGRATION = '20261222180000_ai_access';
export const REQUIRED_EXTENSIONS = ['btree_gist', 'pg_trgm', 'vector'] as const;

/** What a database still needs before the demo can use it. Empty when it is ready. */
export async function missingData(db: PrismaClient, now: Date = new Date()): Promise<string[]> {
  const missing: string[] = [];
  const extensions = await db.$queryRaw<Array<{ extname: string }>>`
    SELECT extname FROM pg_extension`;
  for (const name of REQUIRED_EXTENSIONS)
    if (!extensions.some((e) => e.extname === name)) missing.push(`extension ${name}`);
  const [migrations] = await db.$queryRaw<[{ latest: boolean; open: boolean }]>`
    SELECT
      EXISTS (SELECT 1 FROM _prisma_migrations
              WHERE migration_name = ${LATEST_MIGRATION} AND finished_at IS NOT NULL) AS latest,
      EXISTS (SELECT 1 FROM _prisma_migrations
              WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS open`;
  if (!migrations.latest || migrations.open) return [...missing, 'migrations'];
  const [data] = await db.$queryRaw<
    [{ providers: boolean; products: boolean; domains: number; slots: boolean }]
  >`SELECT
      EXISTS (SELECT 1 FROM providers) AS providers,
      EXISTS (SELECT 1 FROM store_products) AS products,
      (SELECT count(DISTINCT d.domain)::int FROM document_chunks c
        JOIN knowledge_documents d ON d.id = c.document_id) AS domains,
      EXISTS (SELECT 1 FROM appointment_slots
              WHERE status = 'AVAILABLE' AND starts_at > ${now}) AS slots`;
  if (!data.providers || !data.products) missing.push('catalog');
  if (data.domains < 2) missing.push('knowledge base');
  if (!data.slots) missing.push('upcoming slots');
  return missing;
}
