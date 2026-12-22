import { defineConfig } from 'vitest/config';

// Integration tests run against a real PostgreSQL + pgvector database
// (TEST_DATABASE_URL, created by docker compose). They share one database, so
// files run sequentially.
export default defineConfig({
  test: {
    include: [
      'packages/*/test/**/*.int.test.ts',
      'apps/api/test/**/*.int.test.ts',
      'evaluations/test/**/*.int.test.ts',
    ],
    globalSetup: ['./scripts/integration-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    // Waiting for an event of another process; one second is not enough on a busy machine.
    expect: { poll: { timeout: 10_000 } },
    hookTimeout: 120_000,
  },
});
