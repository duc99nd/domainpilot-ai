import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

/** Migrate and seed the dedicated test database before integration tests. */
export default function setup(): void {
  // Only the database: a key in .env must never reach a test.
  if (!process.env['TEST_DATABASE_URL'] && existsSync('.env'))
    process.env['TEST_DATABASE_URL'] = /^TEST_DATABASE_URL=(.+)$/m
      .exec(readFileSync('.env', 'utf8'))?.[1]
      ?.trim();
  const url = process.env['TEST_DATABASE_URL'];
  if (!url) throw new Error('TEST_DATABASE_URL is required for integration tests');
  if (!/_test\b/.test(url))
    throw new Error('Refusing to run integration tests against a non-test database');
  process.env['DATABASE_URL'] = url;
  const env = { ...process.env, DATABASE_URL: url };
  execSync(
    'pnpm --filter @careguide/database exec prisma migrate deploy --config prisma.config.ts',
    { env, stdio: 'inherit' },
  );
  execSync('pnpm --filter @careguide/database db:seed', { env, stdio: 'inherit' });
}
