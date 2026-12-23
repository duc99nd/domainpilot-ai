# DomainPilot AI

[![CI](https://github.com/duc99nd/domainpilot-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/duc99nd/domainpilot-ai/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-5d7018.svg)](LICENSE)

DomainPilot AI is a bilingual assistant (English and Vietnamese) that answers questions from documents, looks up records and prepares changes for the user to confirm. One pipeline serves two separate demos: booking doctors and supporting an online store.

![Booking an appointment, switching to the store, comparing headphones, opening the return policy and preparing a return.](docs/screenshots/domainpilot-highlights.gif)

_Recorded offline: rules plan and answer here, and no language model is called. The badge under each reply says which of the two answered._

[Quick start](#quick-start) · [Architecture](#architecture) · [AI modes](docs/ai-modes.md) · [Evaluation](docs/ai-evaluation.md) · [Add a domain](docs/adding-a-domain.md) · [Deployment](docs/deployment.md)

> **Demo only.** Every clinic, doctor, product, order and document is fictional. Nothing is sold, shipped or refunded. The healthcare assistant does not diagnose or give medical advice. In an emergency in Vietnam, call **115**.

## What it does

- **Answers with sources.** Replies about policies cite the passage they rely on. Without a matching passage, the assistant says that it found no answer.
- **Never changes anything by itself.** The model can read and prepare. A booking, a cancellation or a return exists only after the user confirms it in the interface.
- **Works without a model.** Rules plan and answer by default. A language model is optional, and a failure falls back to the rules visibly.
- **Knows who pays.** Paid requests need a budget or the visitor's own account, and the highest possible cost is reserved before each one is sent.

## Two example domains

|                      | Healthcare: CareGuide AI                                                     | Store support: Cobalt Lane                                               |
| -------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Ask for              | A doctor by specialty, district, fee, time or language                       | A product by type, price, features or stock                              |
| Documents            | 59 clinic documents in both languages: parking, payment, insurance, policies | 4 store policies in both languages: returns, shipping, warranty, payment |
| Records              | Doctors, clinics, free times, your appointments                              | Products, prices, stock, the demo orders of your session                 |
| Needs a confirmation | Book, reschedule, cancel                                                     | Request a return                                                         |
| Answered by rules    | Emergencies and medical questions, before any model call                     | The same emergency rules; medical questions are declined                 |

**Healthcare.** Choosing a time only prepares a booking. It appears in the appointment list after the user confirms.

![A patient finds a dermatologist, picks a time, enters a fictional name, confirms and opens the appointment list.](docs/screenshots/healthcare-booking.gif)

**Store.** Follow-up questions keep the price limit and the compared products. Prices and stock come from tables, not from documents.

![A search for wireless headphones, a comparison table of the first two and a stock check.](docs/screenshots/store-comparison.gif)

<details>
<summary>More recordings: sources, returns, changing an appointment, limits, mobile</summary>

**Open the source of an answer**, then ask something that no policy covers.

![An answer about returns, its source document, and a question about gift wrapping that has no answer.](docs/screenshots/store-sources.gif)

**Request a return.** The server checks the delivery date, and one simulated request is created after the confirmation.

![An order is chosen, the review card is confirmed and the return reference appears in the order list.](docs/screenshots/store-return.gif)

**Reschedule and cancel.** Each needs a confirmation of its own.

![An appointment is moved to another time and then cancelled, with a review card before each change.](docs/screenshots/healthcare-manage.gif)

**Compare two providers** by fees, languages and opening hours.

![Two dentists are selected and compared side by side.](docs/screenshots/healthcare-comparison.gif)

**Safety rules** answer medical questions and emergencies before any model could.

![A question about medication is declined, and an emergency is answered with the number 115.](docs/screenshots/assistant-limits.gif)

**On a phone, in Vietnamese**

<img src="docs/screenshots/mobile.gif" width="300" alt="A search for a dermatologist in Vietnamese is narrowed to English speakers, and a booking is prepared.">

</details>

## AI modes and your own key

| Mode             | Who pays                                      | Limits                                                                      | Default |
| ---------------- | --------------------------------------------- | --------------------------------------------------------------------------- | ------- |
| **Demo**         | Nobody: rules answer                          | 20 messages per minute                                                      | On      |
| **Live AI**      | The site owner, for people with an invitation | 5 turns in 15 minutes, 50 requests per day, a monthly budget (0 by default) | Off     |
| **Your own key** | The visitor, through their own account        | 20 requests per connection, up to the amount that the visitor accepts       | Off     |

No mode ever falls back to another payer, and a conversation is never sent on to a different one. On a public site visitors sign in at OpenRouter with OAuth and PKCE; a field for pasted keys exists only on an installation that you run for yourself.

![An account is connected, a limit of 50 cents is accepted, one question is answered and the account is disconnected.](docs/screenshots/ai-mode-own-account.gif)

_Recorded with a stand-in for the provider: no real account, key, model or charge. The paid modes have not met a real provider yet, so they stay switched off._

[How the modes work, what they can cost, and what to check first](docs/ai-modes.md)

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|"/api/* (same origin)"| W[Next.js web app]
  W --> A[NestJS API]
  A --> G["Agent (LangGraph):<br/>guard, plan, tools,<br/>evidence check, answer"]
  G --> H["Healthcare module"]
  G --> S["Store module"]
  H --> P[(PostgreSQL + pgvector)]
  S --> P
  A --> C["Ledger: who pays,<br/>reservations, limits"]
  C --> P
  G -.->|optional| T["Metered transport"]
  T --> C
  T -.-> L[Model provider]
```

- **A conversation belongs to one domain.** The server fixes it at creation. Tools, documents, history and confirmations are filtered by it, in SQL.
- **PostgreSQL does the coordination.** Bookings, single-use tokens, rate limits and spending limits rely on transactions and constraints, so there is no Redis and no queue.
- **Failures are visible.** Each reply says whether a model, the rules, a button or a fallback produced it.

| Path                | Contents                                                                            |
| ------------------- | ----------------------------------------------------------------------------------- |
| `apps/web`          | Next.js app: assistant, products, orders, directory, appointments, sources, results |
| `apps/api`          | NestJS API: streaming chat, confirmations, AI modes; OpenAPI at `/api/docs`         |
| `packages/ai`       | Agent pipeline, one module per domain, retrieval, model providers                   |
| `packages/domain`   | Search, booking, orders, returns and confirmations in database transactions         |
| `packages/database` | Prisma schema, migrations, fictional seed data                                      |
| `packages/shared`   | Zod schemas, policies, Vietnamese text and time helpers                             |
| `evaluations`       | Datasets, scoring and results                                                       |

The packages are called `@careguide/*`, after the first domain. [Architecture](docs/architecture.md) · [Decisions and their alternatives](docs/engineering-decisions.md)

## Retrieval pipeline

1. **Ingest.** Markdown documents are split along their headings and indexed only if their hash has changed. Accents are folded, so "cau giay" finds "Cầu Giấy".
2. **Search.** Keyword search in PostgreSQL by default; optionally `multilingual-e5-small` vectors on the CPU, merged with reciprocal rank fusion.
3. **Check the evidence.** A passage counts only if enough terms of the question appear in it, or if it is similar enough. Without one, the model is not asked.
4. **Cite.** Only accepted passages get a number. While the answer is streamed, a marker such as `[7]` is removed if there is no passage 7.

An exact scan over fewer than 500 chunks is fast, so there is no approximate vector index. [Details and configuration](docs/rag-pipeline.md)

## Tools and confirmation

The model chooses from typed tools with Zod schemas. Each one is declared as `read` or `prepare`; there is none that writes.

```mermaid
sequenceDiagram
  actor U as User
  participant A as Agent
  participant D as PostgreSQL
  U->>A: "Book Tuesday at 9:00"
  A->>D: prepareAppointment (checks the slot)
  D-->>U: review card with a single-use token
  Note over A: The model never sees the token
  U->>D: Confirm (POST from the button)
  D-->>U: one appointment, also after a double click
```

The token is stored as a hash, expires after ten minutes and is bound to the session, the domain and the action. If two people confirm the same slot, a unique index lets one of them win. The tool log keeps categories, numbers and catalog ids; of free text it keeps only the length. [Agent workflow](docs/agent-workflow.md)

## Credentials and spending

- **A visitor's credential stays in the memory of the API**, for 30 minutes at most. It is not written to the database, logs, cookies or browser storage, and never sent back. A refused key is dropped at once.
- **A turn relies on one consent.** Another model, amount or account, an expiry or a disconnect stops the running turn, and the server checks again right before each request.
- **Reserve, send once, settle.** The ledger reserves the worst case under a database lock and corrects it with the reported cost. There are no retries. An unknown cost stays reserved until somebody reconciles it.
- **Two barriers.** Besides the ledger, the key itself needs a spending limit at the provider. If the server cannot read it, the paid mode stays off, unless the owner vouches for the limit of a gateway or allows OpenAI keys on a private installation.
- **A stop that works in the middle of a turn:** `pnpm ai:access stop`.

[Security controls and known gaps](SECURITY.md)

## Evaluation

What a number means depends on who answered:

| Evidence                | What it covers                                                | State                                                                                                               |
| ----------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Rules, offline          | Whole conversations in both domains, current version          | Below                                                                                                               |
| Real model, historical  | 38 healthcare conversations, before the second domain         | 35 of 38 end to end, 29 of 33 where the model was needed; 22 December 2026, `gpt-5.6-luna` as reported by a gateway |
| Automated tests         | Behaviour of the code, with scripted models and providers     | [Below](#tests)                                                                                                     |
| Stand-ins for providers | Sign-in, spending limits, failures of the paid modes          | Automated; no real request                                                                                          |
| **Not verified**        | A real model on this version, a real account, a deployed site | Open                                                                                                                |

| Rules, passed conversations     | Keyword search | Hybrid search |
| ------------------------------- | -------------- | ------------- |
| Healthcare, regression          | 38/38          | 35/38         |
| Healthcare, held-out, first run | **16/51**      | Unmeasured    |
| Healthcare, held-out, now       | 19/51          | Unmeasured    |
| Store, regression               | 32/32          | 32/32         |

The rules were corrected against the regression cases, so those rows only show that known cases still work. The held-out questions were written and committed before their first run, so 16/51 is the better guide to new wording. It is low: keyword rules miss many phrasings, which is the reason to use a model. The later 19/51 follows fixes and is no independent proof.

[Datasets, metrics, failure analysis and all results](docs/ai-evaluation.md)

## Quick start

You need Node.js 24 (see `.nvmrc`), pnpm 12 (`corepack enable`) and Docker. No API key.

```bash
pnpm install
pnpm demo
```

This starts PostgreSQL in Docker, applies the migrations, loads the fictional data and starts the web app at http://127.0.0.1:3000 and the API at http://127.0.0.1:4000/api/docs. It is safe to run again.

1. Choose **Store support** and send **Show me wireless headphones under 2,000,000 VND**, then **Compare the first two**.
2. Ask **Can I return an unopened headset?** and open the numbered source.
3. Send **I want to return an order**, press **Return** on a delivered item and check the review card.
4. Switch to **Healthcare**, send **Find a dermatologist in Cau Giay** and pick a time.

## Configuration

Everything is set in `.env`, which `pnpm demo` creates from [`.env.example`](.env.example).

| Goal                                         | Settings                                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Rules only, no key (default)                 | `LLM_PROVIDER=mock`                                                                                                                         |
| A model for every message, on your own bill  | `LLM_PROVIDER=openai` with `OPENAI_API_KEY`, or `gemini` with `GOOGLE_API_KEY`                                                              |
| An OpenAI-compatible gateway or local server | `LLM_PROVIDER=openai-compatible` with `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` and `LLM_API_PROTOCOL` (`chat-completions` or `responses`) |
| Semantic search on the CPU                   | `pnpm ai:ingest --embeddings local`, then `RETRIEVAL_MODE=hybrid` and `EMBEDDING_PROVIDER=local`                                            |
| Invitations and own accounts                 | `AI_SPONSORED_ENABLED`, `AI_BYOK_ENABLED`; read [AI modes](docs/ai-modes.md#before-you-switch-a-mode-on) first                              |

A model must support function calling. Keys stay on the server. A provider or gateway can read what you send, so use fictional data only.

## Tests

| Command                         | What it runs                                                                        |
| ------------------------------- | ----------------------------------------------------------------------------------- |
| `pnpm validate`                 | Formatting, ESLint, types, 728 unit tests and the production build                  |
| `pnpm test:integration`         | 216 tests against PostgreSQL: concurrency, spending limits, stand-ins for providers |
| `pnpm test:e2e`                 | 46 browser tests on desktop and mobile, on their own database and ports             |
| `pnpm ai:evaluate --domain all` | The offline evaluation                                                              |
| `node scripts/test-image.mjs`   | The container image, without root and with a read-only file system                  |

Tests and CI use the rules or scripted models, need no secret and make no outside request to a model. Other commands: [CONTRIBUTING.md](CONTRIBUTING.md#scripts).

## Add a domain

Register an id, write a module with typed tools and rules, add documents in both languages, and write evaluation cases. Domains are compiled in; there is no plugin upload. The [guide](docs/adding-a-domain.md) has an example of each step.

## Limitations and trade-offs

- **The rules understand little.** They keep the demo free and reproducible, at the price of the held-out result above.
- **The safety rules miss emergencies.** In the last trial with new sentences they recognized 10 of 20 emergencies and 16 of 20 medical questions. Those misses are fixed; other wordings will still pass. [Details](docs/ai-evaluation.md#safety-rules-on-new-sentences)
- **On topic is not answered.** The evidence check cannot tell whether a passage contains the answer. Hybrid search lets more such passages through.
- **No accounts.** A signed cookie identifies a browser. Clearing it loses its conversations and orders, and the domain selector is not an access control.
- **One API process.** Credentials in its memory end with a restart, and a second instance would need sticky sessions.
- **The paid modes are unproven.** They have been tested against stand-ins only. Token limits rely on a conservative estimate, and the limit at the provider is what holds if it is wrong.
- **Nothing is deployed.** The [deployment guide](docs/deployment.md) describes a setup without monthly costs that has been tried only as a local container.

## License

[MIT](LICENSE). Third-party packages and data: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Contributions: [CONTRIBUTING.md](CONTRIBUTING.md).

Built by [Trinh Van Duc](https://duc99nd.github.io/).
