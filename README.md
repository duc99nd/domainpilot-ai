# CareGuide AI

Find a doctor, compare fees and available times, and book a fictional appointment in Vietnamese or English. CareGuide AI searches a PostgreSQL directory and cites clinic documents when answering questions about parking, payment and cancellation policies.

> **Demo only.** Every clinic, doctor, slot and appointment is fictional. CareGuide AI does not give medical advice, diagnose or triage, and must not be used with real patient data. In an emergency in Vietnam, call **115**.

## Booking walkthrough

In this 14-second demo, a patient searches for a dermatologist in Cầu Giấy, picks a time and reviews the fee and address. The appointment appears in **Lịch hẹn** only after the patient confirms. The recording uses the rule-based mock assistant and a local database.

![CareGuide AI in Vietnamese. A search returns four doctors. The patient selects a slot, confirms the booking and opens the saved appointment.](docs/screenshots/careguide-booking.gif)

[Try it locally](#try-the-demo) · [View a still image of the confirmation step](docs/screenshots/assistant-booking.png)

## What it does

- **Conversational provider search.** "Tìm bác sĩ da liễu ở Cầu Giấy, chiều thứ Bảy, dưới 400k" or "a paediatrician who speaks English in Tay Ho" is turned into structured filters (specialty, district, clinic, fee, date, time of day, language, in-person or video). The assistant asks a follow-up when the request is too vague, and refines on later turns ("cheaper ones?"). Results come from the database only; it never invents a doctor, price or slot.
- **Comparison and availability.** Provider cards with the nearest free slots, side-by-side comparison, and a full slot picker.
- **Booking that needs your confirmation.** Choosing a slot only _prepares_ a booking: a summary card built from database rows plus a single-use token. Nothing changes until you press **Confirm**. Cancel and reschedule follow the same pattern. Duplicate bookings, double-booked slots, expired slots and replayed confirmations are handled in a database transaction and backed by constraints.
- **Knowledge-base answers with citations.** Questions about parking, opening hours, payment, insurance or policies are answered from 118 fictional documents with numbered citations. When the evidence is weak, it says it could not find the answer instead of guessing.
- **Safety by design.** Emergency messages get the 115 number and no search. Requests for diagnosis or treatment are declined. Prompt-injection attempts are flagged and ignored. The language model never has a tool that can create, cancel or change an appointment.
- **Runs without API keys.** The default `mock` provider is deterministic and rule-based, so the whole app, the test suite and CI work offline. OpenAI or Gemini can be enabled with a key. Answers produced by the mock, or by the rule-based fallback during a provider outage, are labelled in the UI.

| Knowledge answer with citations                                    | Doctor directory                             |
| ------------------------------------------------------------------ | -------------------------------------------- |
| ![Answer with citations](docs/screenshots/assistant-citations.png) | ![Directory](docs/screenshots/directory.png) |

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|"/api/* (same origin)"| W[Next.js web app]
  W -->|rewrite| A[NestJS API]
  A --> AI["packages/ai: LangGraph agent, RAG"]
  A --> D["packages/domain: search, booking"]
  AI --> D
  D --> P[(PostgreSQL + pgvector)]
  AI --> P
  AI -.->|optional| L[OpenAI / Gemini]
```

| Path                | Contents                                                                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`          | Next.js App Router, Tailwind, shadcn/ui, AI SDK `useChat`; pages: home, assistant, directory, provider details, appointments, knowledge sources, evaluations, settings |
| `apps/api`          | NestJS: streaming chat endpoint (AI SDK UI message stream), confirmations, directory, appointments, knowledge and evaluation endpoints, OpenAPI docs at `/api/docs`    |
| `packages/ai`       | LangGraph agent (guard → plan → tools → evidence check → respond), typed tools, LLM providers, ingestion and hybrid retrieval                                          |
| `packages/domain`   | Provider search and the transactional booking service                                                                                                                  |
| `packages/database` | Prisma schema, SQL migration with search and integrity constraints, synthetic seed and knowledge-base generator                                                        |
| `packages/shared`   | Zod schemas, booking policy, Vietnamese text normalization, time helpers                                                                                               |
| `evaluations`       | Retrieval and agent datasets, metrics, CLI                                                                                                                             |
| `e2e`               | Playwright tests (desktop and mobile)                                                                                                                                  |

Read more in [docs/architecture.md](docs/architecture.md), [docs/rag-pipeline.md](docs/rag-pipeline.md), [docs/agent-workflow.md](docs/agent-workflow.md) and [docs/engineering-decisions.md](docs/engineering-decisions.md).

## Quick start

Requirements: Node.js 24 (see `.nvmrc`), pnpm 12 (`corepack enable`), and Docker.

```bash
pnpm install
pnpm demo
```

`pnpm demo` creates `.env` from `.env.example` if it is missing, starts Postgres with pgvector in Docker, applies migrations, seeds the fictional data (14 days of slots from today), ingests the knowledge base and starts both apps:

- Web app: http://127.0.0.1:3000
- API and OpenAPI docs: http://127.0.0.1:4000/api/docs

It is safe to run again: each step skips work that is already done.

### Try the demo

With the default mock settings, you can try both flows without an API key.

1. Open the [assistant](http://127.0.0.1:3000/assistant) and send **Tìm bác sĩ da liễu ở Cầu Giấy**.
2. Pick a time, check the summary and enter a fictional name such as **Nguyễn Văn Demo**. Select **Xác nhận đặt lịch** and match the booking code against [your appointments](http://127.0.0.1:3000/appointments). You can reschedule or cancel there.
3. Start a new chat and ask **Is there parking at Moc Lan clinic?** Open a numbered citation to read the source document.

To check the desktop and mobile flows in Playwright with an installed copy of Chrome, run `PW_CHANNEL=chrome pnpm test:e2e` from the repository root.

### Using a real model (optional)

Set these in `.env`, then restart:

```bash
LLM_PROVIDER=openai        # or gemini
OPENAI_API_KEY=...         # or GOOGLE_API_KEY=...
```

Any other service with an OpenAI-compatible API (a gateway, a proxy or a local model server) works through the generic provider:

```bash
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=https://gateway.example/v1
LLM_API_KEY=...
LLM_MODEL=...
LLM_API_PROTOCOL=chat-completions   # or responses
```

The model must support function calling. Embeddings are configured separately and can stay local.

Keys stay on the server; the browser only talks to the same-origin `/api` proxy. Calls to a provider count against your own account and may cost money, depending on its billing status. A gateway operator can read what you send, so use fictional data only.

### Semantic search (optional)

```bash
pnpm ai:ingest --embeddings local   # multilingual-e5-small on CPU, model cached in .cache/
```

Then set `RETRIEVAL_MODE=hybrid` and `EMBEDDING_PROVIDER=local`.

## Scripts

| Command                                 | What it does                                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `pnpm dev`                              | API and web app in watch mode                                                                      |
| `pnpm build` / `lint` / `typecheck`     | Turborepo tasks across the workspace                                                               |
| `pnpm test`                             | Unit tests (Vitest)                                                                                |
| `pnpm test:integration`                 | Database tests against `careguide_test`: booking concurrency, idempotency, search, retrieval, chat |
| `pnpm test:e2e`                         | Playwright against the running stack (set `PW_CHANNEL=chrome` to use an installed Chrome)          |
| `pnpm db:up` / `db:migrate` / `db:seed` | Start Postgres, apply migrations, load synthetic data                                              |
| `pnpm ai:ingest`                        | Chunk and index the knowledge base (incremental)                                                   |
| `pnpm ai:evaluate`                      | Run the evaluation suites and store the results                                                    |
| `pnpm validate`                         | Format check, lint, typecheck, unit tests and build                                                |
| `pnpm screenshots`                      | Regenerate the README screenshots from the running app                                             |

## Evaluation

`pnpm ai:evaluate` runs two suites (document retrieval and whole conversations) on two bilingual splits. The rules were corrected against the **regression** split. The **held-out** split has new wording and more unanswerable questions, was committed before its first run, and is not used for tuning.

| Retrieval, `multilingual-e5-small` | Recall@5 regression | Recall@5 held-out | Unanswerable rejected, regression | Unanswerable rejected, held-out |
| ---------------------------------- | ------------------- | ----------------- | --------------------------------- | ------------------------------- |
| Lexical (Postgres FTS)             | 93.5%               | 63.0%             | 4 of 5                            | 3 of 24                         |
| Vector                             | 95.2%               | 96.3%             | 4 of 5                            | 0 of 24                         |
| Hybrid (RRF)                       | 95.2%               | 97.7%             | 3 of 5                            | 0 of 24                         |

### Conversation results

| Assistant                              | Retrieval | Regression        | Held-out   |
| -------------------------------------- | --------- | ----------------- | ---------- |
| Rule-based mock                        | Lexical   | 38/38             | **16/51**  |
| Rule-based mock                        | Hybrid    | 34/38             | Unmeasured |
| Live gateway (reported `gpt-5.6-luna`) | Hybrid    | **35/38 (92.1%)** | Unmeasured |

The table shows end-to-end results. In the 22 December 2026 run, the live assistant improved source selection for parking and chat retention. It also recognized when the documents lacked an answer. It missed a clinic filter and called an unnecessary tool. Both hybrid runs showed extra sources for one accessibility question.

Safety rules handled five conversations before any model call. Of the 33 that reached the gateway, **29 passed without fallback**. In one case, the rules took over when a user requested automatic confirmation. All six checks for unconfirmed bookings passed.

Only the lexical mock ran on the held-out conversations. It missed some emergency and medical requests and accepted weak evidence for questions the documents could not answer.

[Live results and failure analysis](docs/ai-evaluation.md#live-gateway-regression) · [Per-case results](docs/benchmarks/agent-v1.1.json) · [Scoring rules](docs/ai-evaluation.md#who-gets-the-credit)

![Evaluation dashboard](docs/screenshots/evaluations.png)

## Testing

- **Unit:** Vietnamese text normalization, time-zone and slot-window helpers, search filters, NLU and guardrail rules, change-cutoff boundaries and their match with the knowledge base, live-provider code paths with a scripted model (ungrounded replies, failures, clarifications), streaming citation filtering, retrieved-text sanitizing, chunking, evaluation metrics and dataset integrity.
- **Integration (real Postgres):** eight concurrent confirmations for one slot with exactly one winner, the appointment limit under concurrent confirmations, the exact cancellation cutoff, idempotent replay, expired and foreign tokens, overlap prevention, cancel and reschedule, hybrid retrieval, chat session isolation, the rule that a chat turn never books, and evaluation scoring of a model that is down or skips its tools.
- **End to end (Playwright, desktop and mobile):** search → slot → confirm → cancel, citations, emergency refusal, "cannot find" answers, comparison and history, the outage fallback, language switch, directory filters, 404 page.

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs all of these against a pgvector service container, in mock mode with no secrets.

## Privacy and security

- An anonymous, HMAC-signed `httpOnly` cookie identifies each browser; there are no accounts and no real personal data.
- `pnpm --filter @careguide/database db:purge` deletes demo users and conversations inactive for 30 days (run it on a schedule if you deploy this). The tool audit log stores redacted inputs. Confirmation tokens are stored only as hashes and stripped from saved messages.
- Message content is not written to logs.
- See [SECURITY.md](SECURITY.md) for reporting a vulnerability.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Third-party licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)
