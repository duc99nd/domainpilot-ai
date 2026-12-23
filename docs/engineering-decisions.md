# Engineering decisions

Short records of the choices that shaped the codebase: the context, the decision, and what was given up. Versions were checked against the npm registry in December 2026.

## 1. Toolchain versions

| Choice                                    | Why                                                                                                                                                                                                                                                      |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **TypeScript 6.0.3**, not 7               | `@nestjs/swagger` and `typescript-eslint` peer ranges did not yet accept TypeScript 7.                                                                                                                                                                   |
| **Prisma 7.10.1**, pinned exactly         | npm `latest` pointed to an 8.0 release candidate. Prisma 7 with the `prisma-client` generator (ESM output) and the `@prisma/adapter-pg` driver adapter is the stable path.                                                                               |
| **pnpm 12** `allowBuilds` / `permissions` | pnpm 12 blocks dependency install scripts by default. Only the packages that need native builds are allowed (esbuild, prisma, onnxruntime-node, sharp, …). Telemetry (`@scarf/scarf`) and the agent "skills" shipped inside the `ai` package are denied. |
| **`onnxruntime-node` override to 1.23.2** | Newer releases ship no macOS x64 binary, which breaks local embeddings on Intel Macs. 1.23.2 runs on every platform the project targets.                                                                                                                 |
| **ESM everywhere**, NodeNext resolution   | One module system across the API, packages and scripts. Node packages are built with `tsc`, so imports carry `.js` extensions.                                                                                                                           |
| **System font stack**                     | `next/font/google` downloads fonts at build time; a system stack keeps builds offline-capable and renders Vietnamese diacritics well.                                                                                                                    |

## 2. Postgres does the heavy lifting; no Redis

**Context.** The app needs relational data, full-text search, vector search, transactions and rate limiting.

**Decision.** Use Postgres 17 + pgvector for everything persistent:

- FTS (`to_tsvector('simple', search_text)` with a GIN index),
- trigram indexes,
- `vector` embeddings,
- booking transactions.

Rate limits and the spending ledger are counted there too, so a restart or a second process does not reset them. A coarse limit of `@nestjs/throttler` in memory comes first and keeps most of a flood away from the database.

**Trade-off.** Each counted request costs a write. A site with much traffic would move the counters to Redis; for this demo it would be an extra service with no benefit.

## 3. Booking integrity lives in the database

**Decision.** Three layers, each sufficient on its own for its invariant:

1. **Application.** `BookingService.confirm` runs one transaction:
   - lock the user's row, so that the limit of upcoming appointments is counted without a race;
   - claim the pending action (`updateMany … WHERE consumed_at IS NULL`);
   - move the slot to `BOOKED` only if it is still `AVAILABLE` and far enough in the future;
   - insert the appointment.
2. **Database constraints.** Two constraints back this up:
   - a partial unique index allows one `CONFIRMED` appointment per slot;
   - a `btree_gist` exclusion constraint forbids overlapping confirmed appointments per user.
3. **Error mapping.** Postgres errors `23505`/`23P01` become domain errors such as `SLOT_UNAVAILABLE` and `APPOINTMENT_OVERLAP`.

**Why.** Race conditions are where booking systems fail. An integration test starts eight concurrent confirmations for one slot; exactly one succeeds. Another confirms two slots at once for a user who has room for one.

**Why a lock for the limit.** "At most three" spans several rows, so neither a conditional update nor a unique index can express it. Two concurrent transactions both counted two appointments and both inserted. A row lock per user is short, never blocks other users, and avoids the retries that `SERIALIZABLE` would need.

## 4. Two-step mutations with single-use tokens

**Decision.** Every change goes through two steps:

- **Prepare** (book, cancel or reschedule) stores a `PendingAction` holding only the **SHA-256 hash** of a random token, with a 10-minute TTL, and returns a summary built from database rows.
- **Confirm** happens only through `POST /api/confirmations` when the user presses the button in the UI.

The confirm tools are **not exposed to the language model**. Replaying a consumed token returns the original appointment (idempotency) instead of failing.

**Trade-off.** One extra click. That is the point: the model must never change an appointment by itself, and this enforces it by structure rather than by prompt.

## 5. Anonymous, signed session instead of accounts

**Decision.** The first request gets a random user id in an HMAC-signed, `httpOnly`, `SameSite=Lax` cookie (`cg_session`). Every query is scoped by that id, and a foreign conversation id looks exactly like a missing one.

**Trade-off.** There is no login, and clearing cookies loses your demo appointments. Accounts would add credential handling to a demo whose rule is "no real personal data".

## 6. Vietnamese text: fold accents in the application

**Decision.** `normalizeText` applies NFD, strips combining marks, maps `đ` to `d` and lowercases. The result is stored in `search_text`, and queries go through the same function. FTS uses the `simple` configuration.

**Why.** Users type without diacritics ("gui xe o Moc Lan"). Postgres `unaccent` does not map `đ`, and keeping the logic in TypeScript lets unit tests cover it.

**Trade-off.** Folding merges some words ("nói" vs "nội"). Specialty matching therefore checks the accented form first when the user typed accents.

## 7. Hybrid retrieval with reciprocal rank fusion, exact vector scan

**Decision.** Three retrieval modes:

- **lexical** (FTS with bilingual synonym expansion and corpus stopwords);
- **vector** (pgvector cosine);
- **hybrid** (RRF, k = 60).

Embeddings are opt-in, either local `multilingual-e5-small` or OpenAI/Gemini. Each row records its model and dimension count, and a CHECK constraint compares that count with `vector_dims`.

**Why no HNSW index.** Fewer than 500 chunks scan exactly in a few milliseconds, and an approximate index would only add recall loss. The migration explains when to add one.

**Measured.** See [ai-evaluation.md](ai-evaluation.md): vector ranks best (MRR 93.5%), vector and hybrid keep about 96–98% recall on held-out wording while lexical drops to 63%, and the evidence gate does not separate near-miss questions from answerable ones.

## 8. LangGraph with a deterministic fallback

**Decision.** The agent is an explicit `StateGraph`:

> guard → plan → execute_tools → (repair → plan) | check_evidence → respond

It has a recursion limit and caps on planning rounds and tool calls. With a real provider, planning uses LangChain tool calling (`bindTools`). When the provider fails or times out, the graph falls back to a rule-based planner and labels the turn `degraded`. The default `mock` provider uses those rules directly, so the demo and CI need no API keys.

A planner reply without a tool call is treated as unverified. It is shown only if a conservative wording check finds a plain question back to the user; otherwise the rules plan the turn, so that the answer comes from the database or the documents.

Transactional replies (booking summaries, appointment lists) are always templated from database rows. Only knowledge answers are model-written, and they cite chunks.

**Trade-off.** The rule-based NLU is brittle on unseen phrasing (31% task completion on the held-out set). It is a fallback and a testing tool, not a replacement for a model.

## 9. Streaming with the AI SDK UI message stream, `useChat` instead of Assistant UI

**Decision.** NestJS writes the AI SDK v7 UI message stream:

- `data-*` parts for cards;
- transient `data-status` parts for tool progress;
- text deltas;
- `message-metadata` for latency, tokens and the mock/degraded flags.

The web app uses `@ai-sdk/react` `useChat` with a custom `DefaultChatTransport`:

- the chat id doubles as the conversation id;
- button clicks travel as structured actions (`select_slot`, `show_slots`, `compare`) in message metadata;
- transient status arrives through `onData`.

**Why not Assistant UI.** `@assistant-ui/react` 0.15 does support `ai@7` (through `@assistant-ui/react-ai-sdk`). But nearly every assistant turn here is a custom card, and slot selection sends structured actions rather than user text. Rendering those cards directly from `message.parts` was simpler than mapping them into Assistant UI's primitives. The UI follows the same patterns (thread, composer, stop, retry, copy), just without the dependency.

## 10. Same-origin proxy for the API

**Decision.** Next.js rewrites `/api/*` to the NestJS server.

**Why.** The browser only talks to one origin. That makes the session cookie first-party, avoids CORS on the streaming endpoint, and keeps provider API keys server-side. Streaming was verified through the proxy with Playwright.

## 11. Honest evaluation

**Decision.**

- Mock-mode agent results are always labelled as pipeline tests.
- Real-LLM evaluation runs only when the user passes `--provider` **and** a key is configured; otherwise it is reported as "not run".
- With a live model, fallback and crashed cases count as failures, and end-to-end completion is a separate number.
- A held-out split is committed before its first run, reported without a gate and never used for tuning.
- No scores are published without a run behind them.
- The evaluation write-up records that the agent suite was used to find and fix rule bugs, so its 100% is a regression baseline rather than an accuracy estimate.

## 12. Data retention and logging

- Once a day the API deletes conversations and visitors without activity for 30 days (`RETENTION_DAYS`), and adds free slots. A free host has no scheduled jobs, so the first request of a day starts it; a database lock and a marker keep it to one run.
- The tool audit table stores tool names, status, durations and **redacted** inputs: only arguments that the tool allows.
- Error logs record error types only, never message content.
- Confirmation tokens are stripped from stored message parts.

## 13. One generic provider for OpenAI-compatible gateways

**Decision.** `openai-compatible` takes a base URL, a key and a model. No vendor name appears in the code.

- **It reuses `ChatOpenAI`** and adds no dependency. The protocol is explicit (`LLM_API_PROTOCOL`), because the library otherwise picks Chat Completions or the Responses API from the model name, and gateways do not all support both.
- **It has its own key.** `LLM_API_KEY` is separate from `OPENAI_API_KEY`, so a key can never reach a host that it was not issued for. `OPENAI_BASE_URL` and OpenAI account identifiers in the environment are ignored, requests to another origin are refused, and redirects are errors.
- **Tools are sent as non-strict.** Without that, the Responses API may turn optional search filters into required ones.

**Trade-off.** A gateway sees every message and decides which model answers. The application can check the model name in the reply, but not whether it is true.

## 14. The database decides whether a paid request may be sent

**Decision.** The transport below the model SDK reserves the highest possible cost in PostgreSQL before each request, and settles it afterwards.

**Why.** One message can cause three requests, and the SDK can retry or follow redirects. A limit on chat messages does not see that. A counter in memory forgets everything when a free host sleeps, which it does after 15 minutes.

- **An unknown result stays spent.** After a timeout nobody knows whether the provider charged. Counting too much is the harmless mistake.
- **Models and addresses come from the code.** A visitor cannot enter an address, so the server cannot be used to reach other systems.
- **Prices expire.** After 90 days without a review the models switch themselves off.
- **The provider holds a second limit.** The ledger could be wrong about a price or a token count. A key without a readable limit is therefore not used, unless the owner confirms the limit of a gateway or allows OpenAI keys on a private installation.
- **Consent is a value, not a flag.** A turn keeps the object with version, model and amount that it started with, and the vault lends the credential only to the current one. Changing anything creates a new object, so no field can change in the middle of a turn.

**Trade-off.** Each paid request waits for two short transactions, and a failed request can use up part of the budget.

## 15. Visitors sign in at OpenRouter instead of pasting a key

**Decision.** A public site offers OAuth only. The credential stays in the memory of one process.

**Why.** The key is made for this app, with a limit and a lifetime that the visitor controls, and never passes through a form. Storing it, even encrypted, would keep it longer than the visit and need another key to protect it.

**Trade-off.** A restart ends the connection, and the app cannot simply be scaled to several instances.

## 16. One container with two processes

**Decision.** A small supervisor starts the API on loopback and Next.js on the public port, and ends the container when one of them ends.

**Why.** Two free services would share one allowance of hours, wake up one after the other, and put the API on a public address. One origin also keeps the cookie and the stream simple.

**Trade-off.** Both share 512 MB, so the local embedding model is left out of the image and search uses keywords.
