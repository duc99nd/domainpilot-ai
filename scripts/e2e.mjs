// Browser tests on their own database, ports and web build, always in mock mode:
//
//   pnpm test:e2e [playwright arguments]
//   PW_CHANNEL=chrome pnpm test:e2e        # use the installed Google Chrome
//
// A running development server, its .next folder and its database are never touched.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const API_PORT = process.env.E2E_API_PORT ?? '4100';
const WEB_PORT = process.env.E2E_WEB_PORT ?? '3100';

export function fromDotEnv(name) {
  if (process.env[name] || !existsSync('.env')) return process.env[name];
  const line = readFileSync('.env', 'utf8')
    .split('\n')
    .find((l) => l.startsWith(`${name}=`));
  return line?.slice(name.length + 1).trim();
}

/** The development database with "_e2e_test" added to its name. */
function defaultDatabase() {
  const url = new URL(fromDotEnv('DATABASE_URL') ?? 'postgresql://127.0.0.1:54329/careguide');
  url.pathname = `${url.pathname.replace(/_e2e_test$/, '')}_e2e_test`;
  return url.toString();
}

/** Settings of the isolated stack. No key is passed on, so no paid service can be called. */
export function isolatedEnv() {
  const database = process.env.E2E_DATABASE_URL ?? defaultDatabase();
  if (!/_test$/.test(new URL(database).pathname))
    throw new Error('E2E_DATABASE_URL must name a database that ends in "_test"');
  return {
    ...process.env,
    E2E_API_PORT: API_PORT,
    E2E_WEB_PORT: WEB_PORT,
    DATABASE_URL: database,
    API_PORT,
    API_ORIGIN: `http://127.0.0.1:${API_PORT}`,
    WEB_ORIGIN: `http://127.0.0.1:${WEB_PORT}`,
    NEXT_DIST_DIR: '.next-e2e',
    SESSION_SECRET: 'browser-tests-only-session-secret',
    LLM_PROVIDER: 'mock',
    LLM_MODEL: '',
    LLM_API_KEY: '',
    LLM_BASE_URL: '',
    OPENAI_API_KEY: '',
    GOOGLE_API_KEY: '',
    EMBEDDING_PROVIDER: 'none',
    RETRIEVAL_MODE: 'lexical',
    ALLOW_FAILURE_SIMULATION: 'true',
    // Empty, not missing: a value in .env must not fill the gap.
    AI_SPONSORED_ENABLED: '',
    AI_BYOK_ENABLED: '',
    AI_BYOK_MANUAL_KEYS: '',
    AI_BYOK_WITHOUT_PROVIDER_LIMIT: '',
    SPONSORED_API_KEY: '',
    TURNSTILE_SITE_KEY: '',
    TURNSTILE_SECRET_KEY: '',
    PUBLIC_MODE: '',
    CHAT_RATE_LIMIT_PER_MINUTE: '1000',
  };
}

export function run(command, args, env) {
  const { status } = spawnSync(command, args, { env, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}

/** Idempotent: creates the database if needed, then migrates, seeds, ingests and builds. */
export function prepare(env) {
  run('pnpm', ['turbo', 'run', 'build', '--output-logs=errors-only'], env);
  run('pnpm', ['db:migrate'], env);
  run('pnpm', ['db:seed'], env);
  run('pnpm', ['ai:ingest'], env);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = isolatedEnv();
  prepare(env);
  run('pnpm', ['exec', 'playwright', 'test', ...process.argv.slice(2)], env);
}
