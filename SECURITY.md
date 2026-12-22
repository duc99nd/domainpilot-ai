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
| Rate limiting             | `@nestjs/throttler`: 300 requests per minute per client globally, `CHAT_RATE_LIMIT_PER_MINUTE` (default 20) for chat                                                                                  | `apps/api/src/app.module.ts`, `chat.controller.ts`                        |
| Agent budgets             | Maximum tool calls per turn, maximum planning rounds, graph recursion limit, LLM timeout, cancellation through `AbortSignal`                                                                          | `packages/ai/src/agent/graph.ts`, `llm/provider.ts`                       |
| Safety guard before model | Deterministic emergency (directs to 115) and medical-advice refusals; prompt-injection phrases are flagged, shown as a notice and never obeyed                                                        | `packages/ai/src/agent/guard.ts`                                          |
| Untrusted retrieved text  | Passages are quoted inside `<document>` tags, instruction-like lines are removed, and prompts say passages are data                                                                                   | `packages/ai/src/agent/guard.ts`, `prompts.ts`                            |
| Grounding                 | Evidence gate before citations; invalid `[n]` citation markers are stripped while streaming; "cannot find" answer instead of improvising; model text that no tool backs is not shown (`grounding.ts`) | `packages/ai/src/agent/graph.ts`, `prompts.ts`                            |
| Redacted audit log        | Tool calls are logged with free text reduced to its length; error logs contain error type and message, never request bodies                                                                           | `chat-service.ts`, `apps/api/src/common/errors.filter.ts`                 |
| Retention                 | `pnpm --filter @careguide/database db:purge` deletes conversations, pending actions, tool logs and inactive demo users older than `RETENTION_DAYS` (default 30)                                       | `packages/database/src/purge.ts`                                          |
| Browser headers           | `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Permissions-Policy` (camera, microphone, geolocation off); `X-Powered-By` disabled                                             | `apps/web/next.config.ts`                                                 |
| Network exposure          | API and PostgreSQL bind to `127.0.0.1`; CORS allows only `WEB_ORIGIN`                                                                                                                                 | `apps/api/src/main.ts`, `docker-compose.yml`                              |
| Supply chain              | Lockfile with frozen installs in CI, install scripts allowed only for listed dependencies, CI with read-only `contents` permission and no secrets or API keys                                         | `pnpm-workspace.yaml`, `.github/workflows/ci.yml`                         |

## Known limitations

These are deliberate trade-offs for a local demo:

- **In-memory rate limiting.** Counters live in the API process, reset on restart and are not shared between instances. A multi-instance deployment needs a shared store such as Redis.
- **Anonymous cookie identity.** There are no accounts and no authentication. Whoever holds the cookie owns that session's appointments and conversations; clearing it abandons them. The cookie is not tied to a person, device or IP address.
- **Mock mode is the default.** `LLM_PROVIDER=mock` is a deterministic rule-based provider, not a language model, and it only understands a fixed vocabulary. Guardrails and the evidence gate are heuristics (keyword phrases and thresholds), not guarantees; a real LLM can still produce imperfect text within the limits above.
- **Heuristic safety phrases.** Emergency, medical-advice and injection detection use fixed phrase lists and can miss novel wording or flag harmless text.
- **No Content-Security-Policy header.** Only the headers listed above are set.
- **Retention is a manual script.** Nothing runs `db:purge` on a schedule.
- **Failure simulation is on by default.** `ALLOW_FAILURE_SIMULATION` lets any client request a simulated LLM outage; disable it outside demos.
- **Local infrastructure only.** The Docker Compose file uses a fixed demo database password on a loopback-only port. The repository provisions no cloud resources and ships no hardened deployment.
- **Third-party providers.** If you configure OpenAI, Gemini or an OpenAI-compatible gateway, user messages and retrieved passages are sent to that provider; do not do this with real data. A gateway operator, and whoever it forwards to, can read all of it.

## Supported versions

Only the latest commit on the default branch is maintained. There are no versioned releases.
