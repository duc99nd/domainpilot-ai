import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

export interface PoolOptions {
  /** Most connections of this process. */
  max?: number;
  /** Fail instead of waiting longer for a connection. Covers a database that wakes up. */
  connectionTimeoutMillis?: number;
  /** Give up on a statement after this time. */
  queryTimeoutMillis?: number;
}

export function createPrismaClient(
  connectionString = process.env['DATABASE_URL'],
  { queryTimeoutMillis, ...pool }: PoolOptions = {},
): PrismaClient {
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const adapter = new PrismaPg({
    connectionString,
    ...pool,
    ...(queryTimeoutMillis ? { query_timeout: queryTimeoutMillis } : {}),
  });
  return new PrismaClient({ adapter });
}

export type Database = PrismaClient;
