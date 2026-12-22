// Prepares or updates the database of a deployed demo. Run it by hand from a checkout, before
// the matching version of the app is deployed:
//
//   RELEASE_DATABASE_URL='postgresql://…?sslmode=verify-full' pnpm db:release --confirm <host>
//
// Use the direct address of the database, not the pooled one: migrations need a session.
// Every step can be repeated. Existing conversations and bookings are not touched.
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { confirm: { type: 'string' } } });
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const address = process.env.RELEASE_DATABASE_URL ?? '';
if (!URL.canParse(address)) fail('Set RELEASE_DATABASE_URL to the direct address of the database.');
const url = new URL(address);
const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
if (!local && url.searchParams.get('sslmode') !== 'verify-full')
  fail('RELEASE_DATABASE_URL needs sslmode=verify-full.');
if (/-pooler\./.test(url.hostname)) fail('This is the pooled address. Use the direct one.');
if (values.confirm !== url.hostname)
  fail(`This changes the database on ${url.hostname}. Repeat with --confirm ${url.hostname}`);

// "verify-full" is understood by the driver of the app, but the migration engine of Prisma
// ignores it and would accept any certificate. It has a parameter of its own.
if (url.searchParams.get('sslmode') === 'verify-full') url.searchParams.set('sslaccept', 'strict');

// No key reaches the steps, and .env cannot fill a gap: an empty value counts as set.
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  DATABASE_URL: url.toString(),
  LLM_PROVIDER: 'mock',
  LLM_API_KEY: '',
  OPENAI_API_KEY: '',
  GOOGLE_API_KEY: '',
  EMBEDDING_PROVIDER: 'none',
  RETRIEVAL_MODE: 'lexical',
  // Fixed, because the documents are compared with the ones of the last release.
  CHUNK_SIZE: '700',
  CHUNK_OVERLAP: '100',
};
const run = (title, ...args) => {
  console.info(`\n== ${title}`);
  const { status } = spawnSync('pnpm', args, { env, stdio: 'inherit' });
  if (status !== 0) fail(`"${title}" failed. Nothing after it has run; fix the cause and repeat.`);
};

run('Build', 'turbo', 'run', 'build', '--filter=@careguide/ai...', '--output-logs=errors-only');
run('Migrations', 'db:migrate');
run('Fictional data and free slots', 'db:seed');
run('Documents (keyword index)', 'ai:ingest');

const { createPrismaClient, missingData } = await import('../packages/database/dist/index.js');
const db = createPrismaClient(address);
try {
  const missing = await missingData(db);
  if (missing.length > 0) fail(`Still missing: ${missing.join(', ')}`);
  console.info('\nThe database is ready.');
} finally {
  await db.$disconnect();
}
