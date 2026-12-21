# CareGuide AI — Implementation plan

Status legend: `[x]` done and verified · `[~]` partial · `[ ]` not started

## Phase 1 — Environment and decisions

- [x] Inspect workspace; new isolated repo in `careguide-ai/`
- [x] Verify package versions against the npm registry (see `docs/engineering-decisions.md`)
- [x] Pin Prisma 7.10.1 (npm `latest` is an 8.0 release candidate) and TypeScript 6.0.3 (NestJS/typescript-eslint peers)

## Phase 2 — Monorepo, database, seed data

- [x] pnpm workspaces + Turborepo, strict TypeScript, ESM everywhere
- [x] Docker Compose: `pgvector/pgvector:pg17` on 127.0.0.1:54329, separate test database
- [x] Prisma schema + migration with hand-written SQL (FTS/trigram indexes, partial unique index, overlap exclusion constraint)
- [x] Deterministic catalog: 10 clinics, 30 providers, 8 specialties, 26 services
- [x] Idempotent seed; 14-day slots generated relative to today in Asia/Ho_Chi_Minh
- [x] 118 knowledge-base documents (100 generated from the catalog, 18 hand-written policy docs)

## Phase 3 — Deterministic business logic and REST API

- [x] Provider search (structured filters, availability, pagination)
- [x] Clinic and provider details, comparison
- [x] Booking: prepare → confirm with single-use token, idempotency, cancel, reschedule
- [x] Demo identity (signed cookie) and ownership checks
- [x] NestJS API with Zod validation, OpenAPI, health/readiness, rate limiting

## Phase 4 — RAG

- [x] Markdown loader, normalizer, heading-aware chunker
- [x] Incremental ingestion with content hashes and embedding model tracking
- [x] Lexical (FTS), vector (pgvector), hybrid (RRF) retrieval with filters
- [x] Local multilingual embeddings via transformers.js (opt-in)

## Phase 5 — Agent

- [x] LLM provider abstraction: mock (rule-based), OpenAI, Gemini
- [x] LangGraph workflow with bounded tool execution and evidence checks
- [x] Typed tools with Zod; confirmation-only mutations
- [x] Streaming to the browser (AI SDK UI message stream)
- [x] Guardrails: emergency/medical-advice refusal, prompt-injection notice, simulated-outage fallback to rules
- [x] Chat integration tests: session isolation, no booking without confirm, token never persisted

## Phase 6 — Frontend

- [ ] Landing, assistant, directory, provider details, appointments, sources, evaluations, settings
- [ ] Bilingual UI (vi default)

## Phase 7 — Tests and evaluations

- [ ] Unit, integration (Postgres), Playwright E2E
- [ ] 50+ case evaluation dataset; retrieval + agent pipeline metrics; dashboard

## Phase 8 — Verification and docs

- [ ] Browser verification, screenshots, README and docs

## Phase 9 — Public-release audit

- [ ] Secret scan, data provenance, fresh-clone install/build/test
