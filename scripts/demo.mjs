// One-command local demo: database, migrations, seed, knowledge-base ingest,
// then the API and web app in mock mode. Every step is idempotent, so it is
// safe to run again (slots are regenerated relative to today on each seed).
import { execSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';

const step = (title) => console.info(`\n▸ ${title}`);
const run = (command) => execSync(command, { stdio: 'inherit' });

function check(command, message) {
  try {
    execSync(command, { stdio: 'ignore' });
  } catch {
    console.error(`✗ ${message}`);
    process.exit(1);
  }
}

check(
  'docker info',
  'Docker is not running. Start Docker Desktop (or the Docker daemon) and retry.',
);

if (!existsSync('.env')) {
  step('Creating .env from .env.example (mock mode, no API keys needed)');
  copyFileSync('.env.example', '.env');
}

if (!existsSync('node_modules')) {
  step('Installing dependencies');
  run('pnpm install --frozen-lockfile');
}

step('Starting PostgreSQL + pgvector (Docker Compose)');
run('pnpm db:up');

step('Building workspace packages');
run('pnpm turbo run build --filter=@careguide/api...');

step('Applying migrations');
run('pnpm db:migrate');

step('Seeding fictional clinics, providers and 14 days of slots');
run('pnpm db:seed');

step('Ingesting the knowledge base (unchanged documents are skipped)');
run('pnpm ai:ingest');

step('Starting API (http://127.0.0.1:4000/api/docs) and web app (http://127.0.0.1:3000)');
console.info('  Press Ctrl+C to stop.\n');
const dev = spawn('pnpm', ['dev'], { stdio: 'inherit', shell: process.platform === 'win32' });
const stop = () => dev.kill('SIGINT');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
dev.on('exit', (code) => process.exit(code ?? 0));
