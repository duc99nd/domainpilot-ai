# DomainPilot AI

DomainPilot AI is a bilingual assistant for healthcare booking and e-commerce support. Each domain has its own tools and knowledge base. Users review and confirm changes before they take effect.

![Booking an appointment, switching to the store, comparing headphones, opening the return policy and preparing a return.](docs/screenshots/domainpilot-highlights.gif)

[Quick start](#quick-start) · [Try it in a minute](#try-it-in-a-minute) · [Results](#evaluation) · [AI modes](docs/ai-modes.md) · [Deployment](docs/deployment.md) · [Add a domain](docs/adding-a-domain.md) · [Still image](docs/screenshots/assistant-store.png)

> **Demo only.** Every clinic, doctor, product, order and document is fictional. Nothing is sold, shipped or refunded. The healthcare assistant does not diagnose or give medical advice. In an emergency in Vietnam, call **115**.

The new recordings run **offline**: rules plan and answer, and no language model is called. The badge under each reply says so.

## Two demos, one pipeline

|                      | Healthcare: CareGuide AI                                    | Store support: Cobalt Lane                               |
| -------------------- | ----------------------------------------------------------- | -------------------------------------------------------- |
| Ask for              | A doctor by specialty, district, fee, time or language      | A product by type, price, features or stock              |
| Follow up            | "Compare the first two", "cheaper ones?"                    | "Compare the first two", "Which one is in stock?"        |
| Documents            | 118 clinic documents: parking, payment, insurance, policies | 8 store policies: returns, shipping, warranty, payment   |
| Records              | Doctors, clinics, free times, your appointments             | Products, prices, stock, the demo orders of your session |
| Needs a confirmation | Book, reschedule, cancel                                    | Request a return                                         |
| Answered by rules    | Emergencies and medical questions, before any model call    | The same emergency rules; medical questions are declined |

Both work in English and Vietnamese. New sessions start in English.

<details>
<summary><strong>Book an appointment</strong> · healthcare</summary>

Choosing a time only prepares a booking. It appears in the appointment list after the user confirms.

![A patient finds a dermatologist, picks a time, enters a fictional name, confirms and opens the appointment list.](docs/screenshots/healthcare-booking.gif)

</details>

<details>
<summary><strong>Search and compare products</strong> · store</summary>

The follow-ups keep the price limit and the two compared products. Prices and stock come from tables, not from documents.

![A search for wireless headphones, a comparison table of the first two and a stock check.](docs/screenshots/store-comparison.gif)

</details>

<details>
<summary><strong>Check the source of an answer</strong> · store</summary>

The citation opens the return policy. For a question that no policy covers, the assistant says that it found no answer.

![An answer about returns, its source document, and a question about gift wrapping that has no answer.](docs/screenshots/store-sources.gif)

</details>

<details>
<summary><strong>Request a return</strong> · store</summary>

The server checks the delivery date. One simulated request is created after the user states that the item is unopened and confirms.

![An order is chosen, the review card is confirmed and the return reference appears in the order list.](docs/screenshots/store-return.gif)

</details>

<details>
<summary><strong>Earlier recordings of CareGuide AI</strong> · Vietnamese, historical</summary>

These show the healthcare assistant at commit `793f23e`, before the second domain. A live gateway reported `gpt-5.6-luna` for the searches, comparisons and knowledge questions. Safety rules, buttons and confirmations ran without a model, although the badge of that version still showed the model name. Waiting times are shortened.

**Book an appointment**

![A patient searches for a dermatologist, chooses a time, confirms the booking and opens the saved appointment.](docs/screenshots/careguide-booking.gif)

**Change and cancel it**

![The same appointment is rescheduled and then cancelled. The history shows both entries.](docs/screenshots/careguide-manage.gif)

**Compare two doctors**

![CareGuide uses the previous search results to build a side-by-side comparison.](docs/screenshots/careguide-compare.gif)

**Open a cited document**

![The user opens the parking source, returns to the chat and asks about an undocumented facility.](docs/screenshots/careguide-sources.gif)

**Refine a search on mobile**

<img src="docs/screenshots/careguide-mobile.gif" width="340" alt="Mobile chat narrows the dermatologist list to English speakers and opens a booking for review.">

**Safety rules**

![The chat shows a refusal followed by an emergency notice, without displaying a provider list.](docs/screenshots/careguide-rules.gif)

</details>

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

### Try it in a minute

No API key is needed.

1. Open http://127.0.0.1:3000 and choose **Store support**. Send **Show me wireless headphones under 2,000,000 VND**, then **Compare the first two**.
2. Ask **Can I return an unopened headset?** and open the numbered source.
3. Send **I want to return an order**, press **Return** on a delivered item and check the review card. Nothing is created until you confirm.
4. Switch to **Healthcare**. A separate conversation opens. Send **Find a dermatologist in Cau Giay** and pick a time.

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

### Who pays for the model

The settings page offers three modes. A site starts with the first one only; the owner switches on the others.

| Mode             | Who pays                               | Limits                                               |
| ---------------- | -------------------------------------- | ---------------------------------------------------- |
| **Demo**         | Nobody: rules answer                   | 5 to 20 messages per minute                          |
| **Live AI**      | The owner, for people with a code      | 5 turns in 15 minutes, a monthly budget              |
| **Your own key** | The visitor, through their own account | 20 requests per connection, a limit the visitor sets |

Before each request the server reserves its highest possible cost in the database. If a limit is reached, the request is not sent, and no mode falls back to another payer. Keys of visitors stay in the memory of the server for 30 minutes at most. These modes were tested with stand-ins for the providers, not with real accounts. [How it works, costs and commands](docs/ai-modes.md)

### Semantic search (optional)

```bash
pnpm ai:ingest --embeddings local   # multilingual-e5-small on CPU, model cached in .cache/
```

Then set `RETRIEVAL_MODE=hybrid` and `EMBEDDING_PROVIDER=local`.

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|"/api/* (same origin)"| W[Next.js web app]
  W -->|rewrite| A[NestJS API]
  A --> G["Shared pipeline: guard, plan, tools, evidence check, reply"]
  G --> H["Healthcare module"]
  G --> S["Store module"]
  H --> P[(PostgreSQL + pgvector)]
  S --> P
  G -.->|"optional, metered in the AI modes"| L["Model provider"]
```

- **A conversation belongs to one domain.** The server fixes it at creation and rejects any other value later. Search, citations, history and confirmations are filtered by it.
- **The model can only read or prepare.** Changes need a single-use token and the user's click. Tokens are bound to the user, the domain and the action, and a double click creates one record.
- **Failures are visible.** Each reply says whether a model, the rules, a button or a fallback produced it.

| Path                | Contents                                                                            |
| ------------------- | ----------------------------------------------------------------------------------- |
| `apps/web`          | Next.js app: assistant, products, orders, directory, appointments, sources, results |
| `apps/api`          | NestJS API: streaming chat, confirmations, records; OpenAPI at `/api/docs`          |
| `packages/ai`       | LangGraph pipeline, one module per domain, retrieval, model providers               |
| `packages/domain`   | Search, booking, orders, returns and confirmations in database transactions         |
| `packages/database` | Prisma schema, migrations, fictional seed data                                      |
| `packages/shared`   | Zod schemas, policies, Vietnamese text and time helpers                             |
| `evaluations`       | Datasets, scoring and results                                                       |

The repository contains a Dockerfile and a plan for hosting without monthly costs. Nothing is deployed yet. [Deployment guide](docs/deployment.md)

More: [architecture](docs/architecture.md), [agent workflow](docs/agent-workflow.md), [RAG pipeline](docs/rag-pipeline.md), [decisions](docs/engineering-decisions.md), [multi-domain migration and rollback](docs/multi-domain-notes.md).

### Add a domain

Register an id, write a module with typed tools, add documents in both languages and evaluation cases. The [guide](docs/adding-a-domain.md) has an example of each. Domains are compiled in; there is no plugin upload.

## Evaluation

The two domains have separate datasets, and their numbers must not be combined. **No language model has been measured on the current version.** All current results come from the rule-based mock.

| Current version, whole conversations | Keyword search | Hybrid search |
| ------------------------------------ | -------------- | ------------- |
| Healthcare, regression               | 38/38          | 35/38         |
| Healthcare, held-out, first run      | **16/51**      | Unmeasured    |
| Store, regression                    | 32/32          | 32/32         |

The rules were corrected against the regression cases, so those scores show that known cases still work, not how well new questions are answered. The held-out row, measured before the second domain was added, is the better guide, and it is low. A run after fixes to known kinds of failures gave 19/51, which is not an independent result.

<details>
<summary><strong>Historical: CareGuide AI with a live model, 22 December 2026</strong></summary>

Measured at `160a91e`, before the second domain, through a gateway that reported `gpt-5.6-luna`, with hybrid search. **35 of 38** regression conversations passed end to end, against 34 of 38 for the mock at that time. The model handled 33 of them, and 29 passed without a fallback. All six checks for unconfirmed bookings passed. [Failure analysis](docs/ai-evaluation.md#live-gateway-regression) · [Per-case results](docs/benchmarks/agent-v1.1.json)

| Retrieval, `multilingual-e5-small` | Recall@5 regression | Recall@5 held-out | Unanswerable rejected, regression | Unanswerable rejected, held-out |
| ---------------------------------- | ------------------- | ----------------- | --------------------------------- | ------------------------------- |
| Lexical (Postgres FTS)             | 93.5%               | 63.0%             | 4 of 5                            | 3 of 24                         |
| Vector                             | 95.2%               | 96.3%             | 4 of 5                            | 0 of 24                         |
| Hybrid (RRF)                       | 95.2%               | 97.7%             | 3 of 5                            | 0 of 24                         |

</details>

[Methods, limits and all results](docs/ai-evaluation.md)

## Known limitations

- Keyword rules plan every turn in mock mode and during a fallback. They miss many wordings, as the held-out result shows.
- **The safety rules miss many emergencies.** In the last trial on new sentences they recognized 10 of 20 emergencies and 16 of 20 medical questions. Those misses are fixed; other wordings will still pass. [Details](docs/ai-evaluation.md#safety-rules-on-new-sentences)
- The evidence check tests whether a passage is on topic, not whether it answers the question. Hybrid search accepts more passages that do not.
- The domain selector separates two public demos. It is not an access control, and there are no accounts.
- Conversations and orders belong to a browser cookie. Clearing it loses them.
- The gateway decides which model answers. Its label cannot be checked from here.
- Live AI and own keys have never met a real provider. [What to check first](docs/ai-modes.md#before-you-switch-a-mode-on)

## Commands

| Command                                 | What it does                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------- |
| `pnpm dev`                              | API and web app in watch mode                                                         |
| `pnpm validate`                         | Format check, lint, typecheck, unit tests and build                                   |
| `pnpm test:integration`                 | API and database tests on `TEST_DATABASE_URL`                                         |
| `pnpm test:e2e`                         | Browser tests on their own database and ports (`PW_CHANNEL=chrome` uses your Chrome)  |
| `pnpm db:up` / `db:migrate` / `db:seed` | Start Postgres, apply migrations, load fictional data                                 |
| `pnpm ai:ingest`                        | Index the documents (incremental)                                                     |
| `pnpm ai:evaluate --domain all`         | Run the evaluations; results are kept per domain                                      |
| `pnpm ai:access <command>`              | Invitations, emergency stop and usage of the [AI modes](docs/ai-modes.md#invitations) |
| `pnpm db:release --confirm <host>`      | Prepare the database of a deployed demo                                               |
| `pnpm demo:record --gifs`               | Record the demo videos offline (needs `ffmpeg`)                                       |
| `pnpm screenshots`                      | Take the still images again                                                           |

Tests and CI use mock mode and need no secrets. A live recording is a separate opt-in with a request budget; see [`scripts/record-demo.mjs`](scripts/record-demo.mjs).

## Privacy and security

- An anonymous, HMAC-signed `httpOnly` cookie identifies each browser; there are no accounts and no real personal data.
- The API deletes conversations and visitors without activity for 30 days, once a day. The tool audit log stores redacted inputs. Confirmation tokens are stored only as hashes and stripped from saved messages.
- Message content is not written to logs.
- See [SECURITY.md](SECURITY.md) for reporting a vulnerability.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Third-party licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)
