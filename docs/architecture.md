# Architecture

DomainPilot AI runs two bilingual (English / Vietnamese) assistants on one pipeline: **CareGuide AI** for clinic appointments and **Cobalt Lane** store support. All clinics, providers, products, orders and documents are **fictional**. The healthcare assistant is administrative only and never diagnoses or gives treatment advice. No payment, refund or shipment exists in the store. By default it runs in **mock mode** (a deterministic rule-based provider, no API keys, no network calls).

Related documents: [how to add a domain](adding-a-domain.md), [notes on the multi-domain change](multi-domain-notes.md), [RAG pipeline](rag-pipeline.md) and [agent workflow](agent-workflow.md). Evaluation results live in `ai-evaluation.md`.

## System overview

The browser only ever talks to the Next.js origin. Requests under `/api/*` are rewritten by Next.js to the NestJS API (`apps/web/next.config.ts`), so the session cookie is first-party and provider API keys never reach the browser.

```mermaid
flowchart LR
  Browser["Browser (React 19, AI SDK useChat)"]
  Next["Next.js 16 web app, rewrite /api/* to API"]
  Nest["NestJS API: session, throttling, controllers"]
  Domain["packages/domain: search, booking, directory"]
  AI["packages/ai: LangGraph agent, RAG, LLM providers"]
  Shared["packages/shared: Zod schemas, policy, text, time"]
  DB["packages/database: Prisma client, migrations, seed"]
  PG[("PostgreSQL 17 + pgvector")]
  LLM["Optional: OpenAI, Gemini or an<br/>OpenAI-compatible gateway"]

  Browser -->|"HTTP and SSE, first-party cookie"| Next
  Next -->|"proxy /api/*"| Nest
  Nest --> AI
  Nest --> Domain
  AI --> Domain
  AI -.->|"only if LLM_PROVIDER is not mock"| LLM
  Domain --> DB
  AI --> DB
  DB --> PG
  Shared -.-> Domain
  Shared -.-> AI
  Shared -.-> Nest
  Shared -.-> Next
```

Public, session-independent pages (directory, knowledge sources, evaluations) are rendered on the Next.js server, which calls the API directly through `serverApi` in `apps/web/src/lib/api.ts`. Interactive calls from the browser use `api()` against the same-origin `/api` proxy.

## Domains

```mermaid
flowchart LR
  C["Conversation (domain fixed at creation)"] --> R["Domain registry"]
  R --> H["healthcare: provider and booking tools"]
  R --> S["store: product, order and return tools"]
  H --> K1[("Clinic documents and records")]
  S --> K2[("Store policies and records")]
```

- The server reads the domain from the stored conversation. A different value from a client is rejected, and so is an unknown domain.
- The module's tool catalogue decides what a model sees and what the server runs. Tools read or prepare; none of them changes data.
- Every retrieval query filters by domain before ranking, in all three modes. Document pages and source lists use the same filter.
- Confirmation tokens are bound to user, domain and action. `POST /api/confirmations` and `POST /api/store/confirmations` reject each other's tokens.
- Orders are found by owner. A reference of another session gets the same answer as one that does not exist.

## Packages and dependency direction

Dependencies point one way: apps depend on packages; `ai` depends on `domain`; `domain` and `ai` depend on `database` and `shared`; `shared` depends on nothing in the workspace. This is visible in each `package.json`.

| Workspace           | Responsibility                                                                                                                                                                                                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`   | Zod schemas and types for every boundary (`schemas.ts`), booking policy constants (`policy.ts`), accent folding and tokenizing (`text.ts`), Asia/Ho_Chi_Minh time helpers (`time.ts`).                                                                                                        |
| `packages/database` | Prisma schema, the migrations with hand-written SQL, deterministic seed (`seed.ts`, `catalog/`), retention purge (`purge.ts`), Prisma client factory.                                                                                                                                         |
| `packages/domain`   | Deterministic business logic with no model involved: provider search (`search.ts`), directory (`directory.ts`), booking workflow (`booking.ts`), products, orders and returns (`store.ts`), single-use confirmations shared by both (`confirmations.ts`), typed `DomainError`s (`errors.ts`). |
| `packages/ai`       | RAG (`rag/`: documents, embeddings, ingest, retrieval), LangGraph agent (`agent/`), one module per domain (`domains/`), LLM provider abstraction (`llm/provider.ts`), and `ChatService` that persists a turn.                                                                                 |
| `apps/api`          | NestJS HTTP layer: session middleware, throttling, Zod validation pipes, chat streaming controller, appointments and confirmations, directory, knowledge, evaluations, OpenAPI at `/api/docs`.                                                                                                |
| `apps/web`          | Next.js App Router UI: landing, assistant, directory, provider details, appointments, sources, evaluations, settings. English by default, Vietnamese available.                                                                                                                               |
| `evaluations`       | CLIs for ingestion and evaluation, datasets in `datasets/*.json`, metric functions, saved results in `results/`.                                                                                                                                                                              |
| `packages/config`   | Shared `tsconfig` bases and ESLint flat config.                                                                                                                                                                                                                                               |
| `e2e`, `scripts`    | Playwright specs; demo, dev and integration-test helper scripts.                                                                                                                                                                                                                              |

Rules that keep the layering honest:

- The model never touches the database directly. It can only request tools; the graph validates arguments with Zod and executes them through `domain` services.
- Confirm operations are **not** tools. `BookingService.confirm` is reachable only from `POST /api/confirmations`, and `OrderService.confirmReturn` only from `POST /api/store/confirmations`.
- `apps/web` imports only `@careguide/shared` (types and Zod schemas), never server packages.

## Request lifecycle of one chat turn

`POST /api/chat` streams one assistant turn using the AI SDK UI message stream protocol (server-sent events).

1. **Browser.** `chat-thread.tsx` builds a `DefaultChatTransport` whose `prepareSendMessagesRequest` rewrites the body to `{ conversationId, locale, text | action, simulateOutage? }`. A button click (select slot, compare, show slots) is sent as a structured `action` instead of text.
2. **Proxy.** Next.js rewrites `/api/chat` to the API. The session cookie travels with it.
3. **API.** `SessionMiddleware` verifies or issues the signed cookie and upserts the `DemoUser`. The global `ThrottlerGuard` applies; `POST /chat` has its own limit (`CHAT_RATE_LIMIT_PER_MINUTE`, default 20). `ZodPipe` validates the body against `ChatRequestSchema` (exactly one of `text` or `action`).
4. **ChatService.runTurn** (in `packages/ai`) checks conversation ownership, loads the conversation state and the last 6 turns (each truncated to 500 characters), stores the user message, then runs the LangGraph agent (see [agent workflow](agent-workflow.md)).
5. **Streaming.** The controller maps agent events to UI message stream parts:

| Agent event | Stream part                                     | Persisted?                         |
| ----------- | ----------------------------------------------- | ---------------------------------- |
| `status`    | `data-status` with `transient: true`            | No (progress label only)           |
| `card`      | `data-<type>` (providers, slots, confirmation…) | Yes, as a message part             |
| `citations` | `data-citations`                                | Yes                                |
| `notice`    | `data-notice` (degraded, emergency, scope, …)   | Yes                                |
| `text`      | `text-start`, then `text-delta` chunks          | Yes, as the final `text` part      |
| end of turn | `text-end`, then `message-metadata`             | Metadata stored in `messages.meta` |

`message-metadata` carries `ResponseMeta` (provider, model, `mock`, retrieval mode, intent, latency, time to first token, token usage, tool names, `degraded`, and `execution`: who planned and wrote the turn) plus the persisted `messageId`. 6. **Persistence.** After the graph finishes, the assistant message (cards, citations, notices, then text, with the confirmation token stripped) and the updated `ConversationState` are written in one transaction. 7. **Cancellation.** The controller aborts an `AbortController` when the response closes before it finished (the user pressed Stop). The signal flows through the graph to LLM calls. 8. **Errors.** The stream `onError` returns a stable code (`aborted`, a `DomainError` code, or `INTERNAL_ERROR`) and logs only the error type, never conversation content.

On the client, `onData` reads `data-status` parts to show the current step, and each `data-*` part is rendered by a card component.

## Booking flow

Booking is a two-step, human-in-the-loop protocol. Preparing creates a `PendingAction`; only the user's click executes it.

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant W as Web (confirmation card)
  participant A as API
  participant B as BookingService
  participant D as PostgreSQL

  U->>W: Pick a slot in chat
  W->>A: POST /api/chat (action select_slot)
  A->>B: prepareBooking(userId, slotId)
  B->>D: Read slot, check lead time and overlap
  B->>D: Insert PendingAction (token hash, expiresAt = now + 10 min)
  B-->>A: ConfirmationSummary with one-time token
  A-->>W: data-confirmation part (token in browser only)
  Note over A,D: The stored message has token set to null
  U->>W: Enter fictional patient name, press Confirm
  W->>A: POST /api/confirmations (token, patientName)
  A->>B: confirm(userId, token, patientName)
  B->>D: Find PendingAction by sha256(token), check owner and expiry
  B->>D: BEGIN
  B->>D: UPDATE pending_actions SET consumed_at WHERE consumed_at IS NULL
  B->>D: UPDATE slot to BOOKED WHERE status = AVAILABLE
  B->>D: INSERT appointment (idempotency key = pending action id)
  B->>D: Save resultAppointmentId in payload, COMMIT
  B-->>A: appointment, replayed = false
  A-->>W: Booked, reference code CG-XXXXXX
  U->>W: Press Confirm again or reload
  W->>A: POST /api/confirmations (same token)
  B-->>W: Same appointment, replayed = true
```

Key properties, all in `packages/domain/src/booking.ts`:

- **Token.** `randomBytes(32)` encoded as base64url, returned once. Only `sha256(token)` is stored (`pending_actions.token_hash`, unique). Lifetime is `BOOKING_POLICY.confirmationTtlMinutes` = 10 minutes.
- **Ownership.** A token owned by another user is indistinguishable from an unknown one (`CONFIRMATION_INVALID`, HTTP 404).
- **User lock.** The transaction first locks the user's row (`SELECT … FOR NO KEY UPDATE` on `demo_users`), so confirmations of one user run one after another and each sees the appointments of the previous one. Different users do not block each other.
- **Claim.** Then `updateMany ... WHERE consumed_at IS NULL` lets exactly one concurrent request win. A loser re-reads the action and replays the stored result.
- **Conditional slot update.** `updateMany` sets the slot to `BOOKED` only where `status = AVAILABLE` and the start time is at least `bookingLeadMinutes` (60) ahead, and increments `version`. If zero rows change, the error is `SLOT_UNAVAILABLE` or `SLOT_TOO_SOON`.
- **Idempotency.** The appointment's `idempotency_key` is the pending action id (unique per user). A replay returns the same appointment with `replayed: true`. The API records a conversation message only for the first, non-replayed confirmation (`conversation-log.ts`).
- **Last line of defence.** Even if application logic regressed, the database refuses bad states (see below).
- **Cancel and reschedule** use the same prepare/confirm protocol. Both are allowed up to and including `changeCutoffMinutes` (120) before the start; `packages/shared/src/policy.ts` holds the only calculation, and a test compares it with the knowledge-base text. Reschedule keeps the same provider, retires the old appointment first, takes the new slot, releases the old slot and links `rescheduled_from_id`, all in one transaction.
- **Limits.** At most `maxUpcomingAppointments` (3) upcoming confirmed appointments per demo user, counted under the user lock; slots are published `horizonDays` (14) ahead.

## Identity and session

There are no accounts. `SessionMiddleware` (`apps/api/src/common/session.ts`) gives each browser a random UUID in the `cg_session` cookie, signed with HMAC-SHA256 over the user id using `SESSION_SECRET`:

- value: `<userId>.<base64url HMAC>`, verified with `timingSafeEqual`
- attributes: `httpOnly`, `SameSite=Lax`, `Secure` when `NODE_ENV=production`, `Max-Age` 30 days, path `/`
- the user id is never taken from the request body; every query is scoped to it
- `health` and `ready` routes skip the middleware

Because the cookie is the only credential, clearing it abandons the identity (the knowledge base says so in `privacy-and-data-retention`).

## Data model summary

The Prisma schema is in `packages/database/prisma/schema.prisma`; there is one migration, `20261221165521_init`.

| Area          | Tables                                                                               | Notes                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Directory     | `locations`, `specialties`, `clinics`, `providers`, `services`, `provider_schedules` | `search_text` columns hold accent-folded text; specialties carry bilingual `synonyms`.                        |
| Availability  | `appointment_slots`                                                                  | Unique `(provider_id, starts_at)`, `status` AVAILABLE / BOOKED / BLOCKED, optimistic `version` counter.       |
| Booking       | `demo_users`, `appointments`, `pending_actions`                                      | Appointment statuses CONFIRMED / CANCELLED / RESCHEDULED; unique `(user_id, idempotency_key)`.                |
| Conversations | `conversations`, `messages`, `tool_executions`                                       | `state` is Zod-validated JSON; `messages.parts` stores UI parts; `tool_executions` is the redacted audit log. |
| Knowledge     | `knowledge_documents`, `document_chunks`, `chunk_embeddings`                         | One embedding row per `(chunk, model)` with `model`, `dimensions`, `content_hash`.                            |
| Evaluation    | `evaluation_runs`                                                                    | Suite, mode, dataset version, metrics and per-case JSON.                                                      |

Hand-written SQL at the end of the migration (Prisma cannot express these):

| Statement                                                                                                                           | Purpose                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `CREATE EXTENSION vector, pg_trgm, btree_gist`                                                                                      | pgvector, trigram matching, GiST support for the exclusion constraint |
| GIN index on `to_tsvector('simple', document_chunks.search_text)`                                                                   | Lexical full-text search                                              |
| GIN trigram indexes on `providers.search_text` and `clinics.search_text`                                                            | Fuzzy name matching                                                   |
| Partial unique index `appointments_one_confirmed_per_slot` on `slot_id WHERE status = 'CONFIRMED'`                                  | A slot backs at most one confirmed appointment                        |
| Exclusion constraint `appointments_no_user_overlap` (`user_id =`, `tstzrange(starts_at, ends_at) &&`, `WHERE status = 'CONFIRMED'`) | A user cannot hold two overlapping confirmed appointments             |
| `CHECK (ends_at > starts_at)` on slots; `CHECK (consultation_fee_vnd >= 0)` on providers                                            | Basic invariants                                                      |
| `CHECK (vector_dims(embedding) = dimensions)` on `chunk_embeddings`                                                                 | A row cannot misreport its vector size                                |

## Security and privacy controls

- **Keys stay server-side.** `OPENAI_API_KEY`, `GOOGLE_API_KEY` and `LLM_API_KEY` are read only by the API process. The web app proxies `/api/*`; the browser never sees provider endpoints. `GET /api/assistant/info` returns provider, model and mode only, never secrets. `loadConfig` refuses to start in production with a `SESSION_SECRET` that begins with `change-me`.
- **Validation at every boundary.** Zod schemas validate HTTP bodies and queries (`ZodPipe`), tool arguments (`ToolInputSchemas`), front matter and conversation state.
- **Rate limiting.** `@nestjs/throttler` with an in-memory store: 300 requests per minute globally and `CHAT_RATE_LIMIT_PER_MINUTE` (default 20) for `POST /chat`. The UI shows a dedicated message on HTTP 429.
- **Input limits.** `CHAT_MAX_INPUT_CHARS` (default 1000) is enforced by the guard; `AGENT_MAX_TOOL_CALLS` (default 6) bounds tool use per turn; LLM calls have `LLM_TIMEOUT_MS`.
- **Redacted tool audit.** Each tool call is stored in `tool_executions` with free text reduced to its length (`[redacted:N chars]`) by `redactToolInput` in `chat-service.ts`.
- **No tokens at rest.** Only the SHA-256 hash of a confirmation token is stored, and `stripSecrets` sets the token to `null` before a confirmation card is persisted. Reloaded cards render as historical and inactive.
- **Prompt-injection handling.** A deterministic guard flags override phrases and shows a notice; retrieved text is quoted in `<document>` tags with instruction-like lines removed (`sanitizeRetrievedText`); prompts tell the model that passages are data; and the model cannot call confirm tools. Details in [agent workflow](agent-workflow.md).
- **Ownership checks.** Appointments, conversations and pending actions are always filtered by the session user id; foreign ids look like missing ones.
- **Error hygiene.** `ErrorsFilter` maps `DomainError` to stable JSON codes and hides internals; logs contain error type and message only, never request bodies.
- **Retention.** `pnpm --filter @careguide/database db:purge` runs `packages/database/src/purge.ts`, which deletes conversations, pending actions and tool logs older than `RETENTION_DAYS` (default 30) and removes demo users inactive for that long, releasing any slots they held. It is a manual script, not a scheduled job.
- **Browser headers.** `apps/web/next.config.ts` sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, and a `Permissions-Policy` that disables camera, microphone and geolocation. `poweredByHeader` is off. There is no `Content-Security-Policy` header.
- **Network exposure.** The API listens on `127.0.0.1` and Postgres is published on `127.0.0.1` only. CORS allows only `WEB_ORIGIN` with credentials.

See [SECURITY.md](../SECURITY.md) for scope and known limitations.

## Deployment notes

This repository is a local demo. The only infrastructure is `docker-compose.yml`, which runs a single `pgvector/pgvector:pg17` container (`127.0.0.1:${POSTGRES_PORT:-54329}`, named volume `careguide-pg`, `scripts/db-init.sql` creates the `careguide_test` database). The API and web app run as Node processes (`pnpm dev`, or `pnpm demo` for the one-command setup). No cloud resources are provisioned and no deployment manifests are provided.

If someone deploys it anyway, the code expects: a real `SESSION_SECRET`, `NODE_ENV=production` (so the cookie is `Secure`), a shared store for rate limiting if more than one API instance runs (the throttler comment in `app.module.ts` suggests Redis), and a production-grade Postgres with pgvector. `ALLOW_FAILURE_SIMULATION` (default on) lets the settings page simulate an LLM outage and should be disabled outside demos.
