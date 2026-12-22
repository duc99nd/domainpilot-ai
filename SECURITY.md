# Security policy

## Scope

DomainPilot AI is a **demonstration project**. All clinics, providers, appointments, patients, products, orders and documents are fictional, and the assistant is administrative only: it never diagnoses or gives treatment advice.

- **Do not use it with real medical data or real personal data.** It has no authentication, no audit-grade logging and no compliance work for health-data regulations.
- It is not intended for production use as-is. See "Known limitations" below.
- Security reports are welcome for the code in this repository: the NestJS API, the Next.js app, the shared packages, the database schema and migration, the agent and retrieval pipeline, and the scripts and CI workflow.

## Reporting a vulnerability

Please report vulnerabilities **privately**, not in public issues, discussions or pull requests.

Use GitHub private vulnerability reporting for this repository: open the repository's **Security** tab, choose **Report a vulnerability** (or **Advisories**, then **New draft security advisory**), and describe the problem there. This keeps the report visible only to the maintainers.

Helpful details:

- the affected component and file or endpoint
- steps to reproduce, ideally against mock mode with the seeded fictional data
- the impact you expect (for example, booking without confirmation, reading another session's data, key exposure)
- the commit you tested

Do not include real personal or medical data in a report, and do not include live API keys. If you accidentally exposed a key while testing, revoke it first.

If private vulnerability reporting is not enabled for the repository you are looking at, open a minimal public issue that asks for a private channel and contains no technical details.

## What is in place

| Area                      | Control                                                                                                                                                                                               | Where                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Human-in-the-loop booking | The model can only read or prepare. Confirming a booking, cancellation or reschedule is a REST call with a single-use token and an explicit user click; confirm tools are not exposed to the model    | `packages/ai/src/agent/tools.ts`, `packages/domain/src/booking.ts`        |
| Confirmation tokens       | 32 random bytes, returned once, only the SHA-256 hash is stored, 10-minute expiry, bound to the session user, replays return the same result                                                          | `packages/domain/src/booking.ts`                                          |
| Tokens never persisted    | The token is removed from confirmation parts before messages are stored and is not included in what the model sees                                                                                    | `packages/ai/src/agent/chat-service.ts`, `tools.ts`                       |
| Database invariants       | Conditional slot updates in one transaction, partial unique index (one confirmed appointment per slot), exclusion constraint (no overlapping confirmed appointments per user), CHECK constraints      | `packages/database/prisma/migrations/*/migration.sql`                     |
| Session cookie            | Random user id signed with HMAC-SHA256, verified in constant time, `httpOnly`, `SameSite=Lax`, `Secure` in production, 30-day lifetime                                                                | `apps/api/src/common/session.ts`                                          |
| Ownership checks          | Appointments, conversations and pending actions are always filtered by the session user id; foreign ids behave like missing ones                                                                      | `packages/domain`, `packages/ai/src/agent/chat-service.ts`                |
| Server-side keys          | LLM and embedding API keys are read only by the API process; the browser talks to the Next.js origin, which proxies `/api/*`; `/api/assistant/info` returns no secrets                                | `apps/web/next.config.ts`, `apps/api/src/config.ts`                       |
| Secret hygiene            | `.env` is git-ignored; the API refuses to start in production with a `SESSION_SECRET` that starts with `change-me`; a missing provider key is a startup error, not a silent fallback                  | `.gitignore`, `apps/api/src/config.ts`, `packages/ai/src/llm/provider.ts` |
| Input validation          | Zod validation of HTTP bodies and queries, tool arguments, front matter and persisted state; message length limit (`CHAT_MAX_INPUT_CHARS`)                                                            | `apps/api/src/common/zod.ts`, `packages/shared/src/schemas.ts`            |
| Rate limiting             | Counters in PostgreSQL that survive a restart: chat per session and address, new sessions, invitation codes, connections. A coarse limit per process comes first                                      | `apps/api/src/access/rate-limiter.ts`, `common/throttle.ts`               |
| Agent budgets             | Maximum tool calls per turn, maximum planning rounds, graph recursion limit, LLM timeout, cancellation through `AbortSignal`                                                                          | `packages/ai/src/agent/graph.ts`, `llm/provider.ts`                       |
| Safety guard before model | Deterministic emergency (directs to 115) and medical-advice refusals; prompt-injection phrases are flagged, shown as a notice and never obeyed                                                        | `packages/ai/src/agent/guard.ts`                                          |
| Untrusted retrieved text  | Passages are quoted inside `<document>` tags, instruction-like lines are removed, and prompts say passages are data                                                                                   | `packages/ai/src/agent/guard.ts`, `prompts.ts`                            |
| Grounding                 | Evidence gate before citations; invalid `[n]` citation markers are stripped while streaming; "cannot find" answer instead of improvising; model text that no tool backs is not shown (`grounding.ts`) | `packages/ai/src/agent/graph.ts`, `prompts.ts`                            |
| Redacted audit log        | Tool calls are logged with free text reduced to its length; error logs contain error type and message, never request bodies                                                                           | `chat-service.ts`, `apps/api/src/common/errors.filter.ts`                 |
| Retention                 | Once a day the API deletes conversations, prepared actions, tool logs and inactive visitors older than `RETENTION_DAYS` (default 30), and records of paid requests after 62 days                      | `packages/database/src/maintenance.ts`                                    |
| Browser headers           | Content Security Policy with a nonce per page, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Permissions-Policy`; HSTS in public mode; `X-Powered-By` disabled               | `apps/web/src/proxy.ts`, `next.config.ts`                                 |
| Cross-site requests       | Every write must come from the origin of the site. The AI modes also need a token bound to the session. In public mode the cookie is `__Host-cg_session`                                              | `apps/api/src/common/origin.ts`, `session.ts`                             |
| Spending                  | The highest cost of each request is reserved in the database before it is sent. No automatic retry, no redirect, addresses and models from a fixed list, emergency stop, budget of 0 by default       | `packages/ai/src/llm/metered.ts`, `apps/api/src/access/ledger.ts`         |
| Invitations               | 100 random bits, only the SHA-256 digest is stored, single use, bound to one session, revocable                                                                                                       | `apps/api/src/access/ledger.ts`                                           |
| Credentials of visitors   | Only in the memory of the API, 30 minutes at most, bound to one session; never in the database, logs, cookies, browser storage or replies. Pasted keys are refused on public sites                    | `apps/api/src/access/vault.ts`                                            |
| Public mode               | Refuses to start with unsafe settings, answers only on its own host, hides the API description, single evaluation cases and the outage simulation                                                     | `apps/api/src/config.ts`, `main.ts`                                       |
| Container                 | Runs without root, holds no secret, and gives the web process neither the database address nor a key                                                                                                  | `Dockerfile`, `scripts/start-production.mjs`                              |
| Network exposure          | API and PostgreSQL bind to `127.0.0.1`, also inside the container; CORS allows only `WEB_ORIGIN`                                                                                                      | `apps/api/src/main.ts`, `docker-compose.yml`                              |
| Supply chain              | Lockfile with frozen installs in CI, install scripts allowed only for listed dependencies, CI with read-only `contents` permission and no secrets or API keys                                         | `pnpm-workspace.yaml`, `.github/workflows/ci.yml`                         |

## Known limitations

These are deliberate trade-offs:

- **One process holds the visitors' credentials.** A restart ends their connections, and a second instance would need sticky sessions. JavaScript cannot guarantee that a dropped credential is overwritten in memory.
- **The operator could read them.** A visitor who connects an account trusts the owner of the site and its host. The limit at the provider is what protects the account; disconnecting here does not revoke the key there.
- **Client addresses depend on the host.** Until `TRUSTED_PROXY_HOPS` has been checked on the real host, all visitors share the limits per address.
- **Paid modes are tested with stand-ins only.** No real provider, sign-in or Turnstile check has been used.
- **Anonymous cookie identity.** There are no accounts and no authentication. Whoever holds the cookie owns that session's appointments and conversations; clearing it abandons them. The cookie is not tied to a person, device or IP address.
- **Mock mode is the default.** `LLM_PROVIDER=mock` is a deterministic rule-based provider, not a language model, and it only understands a fixed vocabulary. Guardrails and the evidence gate are heuristics (keyword phrases and thresholds), not guarantees; a real LLM can still produce imperfect text within the limits above.
- **Heuristic safety phrases.** Emergency, medical-advice and injection detection use fixed phrase lists and can miss novel wording or flag harmless text.
- **Styles are not restricted by the Content Security Policy** (`'unsafe-inline'`), and development mode sends no policy.
- **Retention needs a running app.** The daily task runs at the start and with the first request of a day. Nothing is deleted while the site sleeps.
- **Failure simulation is on by default** outside public mode. `ALLOW_FAILURE_SIMULATION` lets any client request a simulated LLM outage.
- **Nothing is deployed.** The Docker Compose file is for local use, with a fixed password on a loopback-only port. The [deployment guide](docs/deployment.md) describes a hosted setup that has not been tried on the real hosts.
- **Third-party providers.** If a model answers, in any mode, user messages and retrieved passages are sent to that provider; do not do this with real data. A gateway operator, and whoever it forwards to, can read all of it.

## Supported versions

Only the latest commit on the default branch is maintained. There are no versioned releases.
