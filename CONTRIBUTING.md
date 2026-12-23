# Contributing to DomainPilot AI

Thanks for your interest. DomainPilot AI is a demo of a bilingual (English / Vietnamese) assistant for healthcare booking and store support. It runs on **fictional data only** and never diagnoses or advises on treatment. Contributions must keep both properties.

## Prerequisites

| Tool          | Version                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| Node.js       | `.nvmrc` pins 24; `engines` in `package.json` requires `>=22.12`                                              |
| pnpm          | The version in the `packageManager` field of `package.json` (Corepack picks it up); `engines` requires `>=10` |
| Docker        | Any recent Docker with Compose, to run PostgreSQL 17 with pgvector                                            |
| Google Chrome | Optional, for E2E tests without downloading Playwright's Chromium (see below)                                 |

No API keys are needed. The default configuration is mock mode with lexical retrieval.

## Setup

```bash
nvm use                      # picks the version from .nvmrc
corepack enable              # makes the pinned pnpm available
pnpm install
cp .env.example .env         # safe local defaults, no secrets
pnpm db:up                   # PostgreSQL + pgvector on 127.0.0.1:54329
pnpm db:migrate
pnpm db:seed                 # fictional clinics, providers and 14 days of slots
pnpm ai:ingest               # chunk and index the knowledge base
pnpm dev                     # API on :4000, web app on :3000
```

Or run everything in one command: `pnpm demo` (checks Docker, creates `.env`, starts the database, migrates, seeds, ingests and starts the dev servers). Every step is idempotent.

- Web app: http://127.0.0.1:3000
- API docs (OpenAPI): http://127.0.0.1:4000/api/docs

## Scripts

All scripts are defined in the root `package.json`.

| Script                  | What it does                                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`              | Runs the web app and the API in watch mode through Turborepo                                                                                                      |
| `pnpm build`            | Builds every workspace (`turbo run build`)                                                                                                                        |
| `pnpm lint`             | ESLint across workspaces                                                                                                                                          |
| `pnpm typecheck`        | TypeScript type checks across workspaces                                                                                                                          |
| `pnpm test`             | Unit tests across workspaces (no database needed)                                                                                                                 |
| `pnpm test:integration` | Builds the API and its packages, then runs Vitest integration tests against `TEST_DATABASE_URL`                                                                   |
| `pnpm test:e2e`         | Playwright end-to-end tests against the real API and web app                                                                                                      |
| `pnpm format`           | Prettier, writes changes                                                                                                                                          |
| `pnpm format:check`     | Prettier, check only                                                                                                                                              |
| `pnpm db:up`            | Starts the PostgreSQL container with Docker Compose and waits until it is healthy                                                                                 |
| `pnpm db:migrate`       | Applies Prisma migrations (`prisma migrate deploy`)                                                                                                               |
| `pnpm db:seed`          | Seeds the deterministic fictional catalogue and regenerates slots relative to today                                                                               |
| `pnpm ai:ingest`        | Idempotent knowledge-base ingestion; accepts `--embeddings local\|openai\|gemini`, `--reembed`, `--verbose`                                                       |
| `pnpm ai:evaluate`      | Runs the retrieval and agent evaluation suites; accepts `--suite`, `--dataset`, `--modes`, `--embeddings`, `--provider`, `--cases`, `--smoke`, `--k`, `--no-save` |
| `pnpm demo`             | One-command local demo (database, migrations, seed, ingest, dev servers)                                                                                          |
| `pnpm validate`         | `format:check`, `lint`, `typecheck`, `test` and `build`, in that order                                                                                            |
| `pnpm demo:record`      | Records the demo videos offline; `--gifs` also renews those in `docs/screenshots`. Needs `ffmpeg`                                                                 |
| `pnpm ai:access`        | Invitations, emergency stop, usage and reconciliation of the [AI modes](docs/ai-modes.md#invitations)                                                             |
| `pnpm db:release`       | Prepares the database of a deployed demo; asks for its host name with `--confirm`                                                                                 |
| `pnpm screenshots`      | Regenerates the images in `docs/screenshots` with Playwright (desktop project)                                                                                    |

Useful workspace scripts not exposed at the root: `pnpm --filter @careguide/database db:reset` (drop, migrate, seed), `db:purge` (retention job), `kb:generate` (regenerate per-clinic knowledge-base files from the catalogue).

## Project layout

```text
apps/
  api/            NestJS API: session cookie, throttling, chat streaming, confirmations
  web/            Next.js app (English by default, Vietnamese available)
packages/
  shared/         Zod schemas, booking policy, text normalization, time helpers
  database/       Prisma schema, migration with hand-written SQL, seed, purge job
  domain/         Deterministic search, directory and booking logic
  ai/             RAG pipeline, LangGraph agent, LLM provider abstraction
  config/         Shared tsconfig and ESLint configuration
evaluations/      Datasets, metrics, ingestion and evaluation CLIs, saved results
data/
  knowledge-base/ Fictional Markdown documents (vi and en) with front matter
e2e/              Playwright specs
scripts/          Local demo, browser tests, recordings, release and container start
docs/             Architecture, retrieval, agent, AI modes, deployment, evaluation
```

Start with [docs/architecture.md](docs/architecture.md). Dependencies point one way: `shared` has no internal dependencies; `database` and `domain` use `shared`; `ai` uses `domain`, `database` and `shared`; `apps/web` imports only `shared`.

## Coding conventions

- **TypeScript strict.** The base config in `packages/config/tsconfig.base.json` enables `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride` and `noFallthroughCasesInSwitch`. Do not weaken it.
- **ESM everywhere.** Node packages (`shared`, `database`, `domain`, `ai`, `evaluations`, `apps/api`) import relative modules with the `.js` extension, for example `import { x } from './booking.js'`. Use `import type` for type-only imports (ESLint enforces `consistent-type-imports`).
- **Zod at boundaries.** Validate HTTP input, tool arguments, front matter, configuration and persisted JSON with Zod. Shared schemas live in `packages/shared/src/schemas.ts`.
- **Business rules live in `packages/domain`,** not in controllers, components or prompts. The language model must never be the only thing enforcing a rule.
- **The model never writes.** New tools may read or prepare. Anything that changes appointments goes through the prepare/confirm protocol and is not exposed to the model.
- **No real personal data. Fictional data only.** Clinics, providers, phone numbers, patient names and documents must be invented. Never add real people, real clinics, real phone numbers or real health information, in code, fixtures, tests, screenshots or issues.
- **Accent-insensitive text.** Use `normalizeText` from `packages/shared/src/text.ts` for both indexing and querying Vietnamese text.
- **Console output.** ESLint allows `console.info`, `console.warn` and `console.error` only.
- **Formatting.** Prettier (single quotes, trailing commas, 100 columns, semicolons). Run `pnpm format` before committing.
- **Keep docs in sync.** The booking policy constants in `packages/shared/src/policy.ts` and the policy documents in `data/knowledge-base/` must agree.

## Running integration and E2E tests

### Integration tests

They run against a real PostgreSQL with pgvector and share one database, so files run sequentially.

```bash
pnpm db:up
pnpm test:integration
```

`TEST_DATABASE_URL` (from `.env`) must point to a database whose name ends in `_test`; the setup script refuses anything else, then migrates and seeds it. The `careguide_test` database is created by `scripts/db-init.sql` the first time the Docker volume is initialised. If your volume predates it, create it manually:

```bash
docker compose exec postgres psql -U careguide -d careguide -f /docker-entrypoint-initdb.d/00-init.sql
```

### End-to-end tests

`pnpm test:e2e` builds the apps and prepares everything it needs: a database of its own (the name of yours with `_e2e_test` added), ports 3100, 4100 and 4101, and a stand-in for the providers. Running development servers and their data are not touched.

```bash
pnpm db:up
pnpm exec playwright install chromium   # skip if you use PW_CHANNEL=chrome
pnpm test:e2e
```

To use an installed Google Chrome instead of Playwright's Chromium, set the channel:

```bash
PW_CHANNEL=chrome pnpm test:e2e
```

The `desktop` project runs everything; the `mobile` project runs only specs tagged `@mobile`. The screenshot spec is excluded unless `SCREENSHOTS` is set (`pnpm screenshots`).

### Evaluations

`pnpm ai:evaluate` needs a migrated, seeded and ingested database. Without `--provider` it evaluates the deterministic mock pipeline, which says nothing about language-model quality; a real model runs only when you ask for it explicitly: on the free tier with `--provider gemini --billing-confirmed`, or against a paid gateway with `--provider openai-compatible --paid-gateway <host>`. Remote embeddings are always rejected ([live model runs](docs/ai-evaluation.md#live-model-runs)). Use `--no-save` to avoid writing results.

Add a case to the regression set (`evaluations/datasets/*.json`) when you fix wording that failed. Do not change rules, prompts, thresholds or documents because of a held-out case (`evaluations/datasets/heldout/`). If you must, move the case to the regression set and publish a new held-out version; see [docs/ai-evaluation.md](docs/ai-evaluation.md#rules-for-the-held-out-set).

## Commit style

Use [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary` in the imperative mood, for example `fix(domain): release slot when a reschedule fails`. Common types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`. Keep commits focused; explain the why in the body when it is not obvious.

## Pull request checklist

Before opening a pull request:

- [ ] `pnpm validate` passes (format check, lint, typecheck, unit tests, build)
- [ ] `pnpm test:integration` passes if you touched `packages/database`, `packages/domain`, `packages/ai` or the API
- [ ] `pnpm test:e2e` passes if you touched the web app, the chat stream or the booking flow
- [ ] New behaviour has tests (unit, integration or an evaluation case in `evaluations/datasets/*.json`)
- [ ] Schema changes include a new Prisma migration; hand-written SQL stays in the migration
- [ ] No secrets, API keys or `.env` files committed
- [ ] No real personal or medical data anywhere; new documents and fixtures are fictional
- [ ] User-facing text exists in both Vietnamese and English
- [ ] Documentation under `docs/` is updated when behaviour or architecture changes
- [ ] The pull request description explains what changed and why

CI (`.github/workflows/ci.yml`) runs the same checks, plus integration tests, evaluations in mock mode and the Playwright suite, with no API keys.

## Reporting security issues

Do not open a public issue for vulnerabilities. See [SECURITY.md](SECURITY.md).
