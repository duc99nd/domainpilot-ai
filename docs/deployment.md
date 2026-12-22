# Deployment guide

A proposal for a public demo without monthly costs: one free web service on Render and one free PostgreSQL database on Neon, both in Singapore. **Nothing has been deployed.** The image and the release command were tested on a developer's computer only; see [what was measured](#measurements).

## Overview

```mermaid
flowchart LR
  V[Visitor] -->|HTTPS| R[Render: TLS, one public address]
  subgraph C["One container, 512 MB"]
    S["start.mjs (supervisor)"]
    W["Next.js on $PORT"]
    A["API on 127.0.0.1:4000"]
    S --- W
    S --- A
    W -->|/api| A
  end
  R --> W
  A -->|TLS, verified, at most 5 connections| N[("Neon PostgreSQL 17<br/>pgvector, pg_trgm, btree_gist")]
  A -.->|only in the paid AI modes| O[OpenRouter]
  O2["Owner's computer:<br/>pnpm db:release, pnpm ai:access"] --> N
```

- The web app gets no database address, no session secret and no key. `start.mjs` passes it a fixed list of variables.
- If one process ends, the container ends with an error and the host starts it again.
- There is no Redis, no worker, no disk and no scheduled job. Limits, invitations and usage are in PostgreSQL. Free slots and the deletion of old data are handled by the API [once a day](#daily-upkeep).

## Which plan

Checked on 22 December 2026. Look again before you decide.

| Option                      | Per month                    | What you get                                                                                                                                             |
| --------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Render Free + Neon Free** | 0 USD                        | Sleeps after 15 minutes, first visit then waits: Render says [about a minute](https://render.com/docs/free), and [our start](#measurements) comes on top |
| Render Starter + Neon Free  | 7 USD                        | Always on, more CPU. **The same 512 MB**, so it does not help with memory problems                                                                       |
| Railway Hobby + Neon Free   | 5 USD minimum, then by usage | 5 USD of usage included. Compare with the measured memory first                                                                                          |

A domain that you already own is assumed. Its renewal, and credit for a language model, cost extra. Do not keep the free service awake with artificial requests.

| Free allowance                                         | What it means here                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Render: 750 hours per month and workspace              | Enough for this one service. Another free service shares them                  |
| Render: 5 GB of traffic, build minutes                 | Without a payment method the service stops when they are used up               |
| Neon: 100 compute hours, about 400 hours at 0.25 units | The database sleeps after 5 minutes. Health probes do not touch it             |
| Neon: 1 GB of storage, 5 GB of traffic                 | See [storage](#storage). The project is suspended when an allowance is used up |

## Before you publish: decisions

1. **Host name.** The files use `demo.example.com`. Choose a subdomain that you control and that has no DNS record yet.
2. **Accounts.** Render and Neon, without a payment method if possible, so that nothing can be charged.
3. **Repository access.** Render needs to read this private repository. Grant access to this one only.
4. **Paid AI modes.** Leave both off for the first release.

## Runbook

### 1. Commit to deploy

Automated by CI, decided by you. Push the reviewed commit to `main`, and wait until CI passes. `render.yaml` has automatic deployments switched off.

### 2. Database

By hand. Create a Neon project with PostgreSQL 17 in `aws-ap-southeast-1`. Copy two addresses into your password manager and set `sslmode=verify-full` in both:

| Address                  | Used by                         |
| ------------------------ | ------------------------------- |
| Direct                   | The release command, migrations |
| Pooled (`-pooler` in it) | The running app                 |

If possible, create a role for the app that can read and write but not change tables, and use it in the pooled address:

```sql
CREATE ROLE demo_app LOGIN PASSWORD '<random>';
GRANT USAGE ON SCHEMA public TO demo_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO demo_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO demo_app;
```

### 3. Release the data

Automated by one command, started by you, from a checkout of the same commit:

```bash
read -rs RELEASE_DATABASE_URL && export RELEASE_DATABASE_URL
```

```bash
pnpm db:release --confirm <host of the direct address>
```

It insists on a valid certificate, also for the migrations, where Prisma ignores `verify-full` on its own. It applies the migrations, loads the fictional data, indexes the documents and checks the result. It can be repeated and never touches conversations or bookings. It is not part of the start of the container, so a wake-up does no such work.

### 4. Web service

1. Replace `demo.example.com` in `render.yaml` with your host, in both places, and commit.
2. In Render, create a Blueprint from the repository. Check that it shows **Free** and **Singapore** before you apply it.
3. Enter the pooled address as `DATABASE_URL`. Render generates `SESSION_SECRET`.
4. Deploy by hand.

Until the domain works, visitors of the `onrender.com` address are sent to your host, and only this probe answers there:

```bash
curl -i https://<service>.onrender.com/api/health
```

### 5. Domain

1. Check that the subdomain has no A, AAAA or CNAME record.
2. Add the CNAME that Render shows, in Cloudflare with **DNS only**. Change no other record.
3. Wait for the certificate, then run the checks below.
4. Switch off the `onrender.com` address in the settings of the service (`renderSubdomainPolicy: disabled`).

With "DNS only" the firewall and the cache of Cloudflare are not in the path.

### 6. Checks

```bash
curl -s https://<host>/api/ready
```

`{"status":"ready"}` means: migrations, extensions, catalog, documents and free slots are there. Otherwise the reply is 503 and the log of the service names what is missing. Then check in a browser:

- `http://` leads to `https://`, and both assistants answer.
- A long answer appears piece by piece, and **Stop** works.
- In the developer tools, the cookie is called `__Host-cg_session` and is `Secure`, `HttpOnly` and `SameSite=Lax`.
- `/api/docs` returns 404.

### Client addresses

Limits per address need the real address of a visitor. Render does not document what it puts into `X-Forwarded-For`, so the first release trusts nothing (`TRUSTED_PROXY_HOPS=0`). All visitors then share one limit with more room: 60 messages per minute together, besides 5 per session. A single busy visitor can use that up for the others, which costs nothing, but blocks the chat for a minute. **Settle it before you switch on a paid mode.** Set the value to `1` and send 31 requests, each with another forged address:

```bash
for i in $(seq 1 31); do curl -s -o /dev/null -w '%{http_code} ' -H "X-Forwarded-For: 198.51.100.$i" https://<host>/api/ai/status; done
```

| Result                                                       | Meaning                                                                |
| ------------------------------------------------------------ | ---------------------------------------------------------------------- |
| The last one is 429, and a phone on another network gets 200 | Correct                                                                |
| All are 200                                                  | The forged address was believed. Lower the value                       |
| The last one is 429, and the phone gets 429 as well          | A proxy was counted instead of the visitor. Raise the value and repeat |

### 7. Paid modes, later

Follow [AI modes: before you switch a mode on](ai-modes.md#before-you-switch-a-mode-on). Create a Turnstile widget for exactly your host, and enter its two keys in Render.

## When something goes wrong

| Situation                        | What to do                                                                                                                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Costs must stop now              | `pnpm ai:access stop all` with `DATABASE_URL` of the site, or the [statement below](#emergency-stop-without-a-checkout). Applies to the next request. Then revoke the key at the provider |
| A new version is broken          | In Render, choose the last good deployment and **Rollback**. Migrations only add to the schema, so the older version keeps working                                                        |
| A key may have leaked            | Create a new one, replace it in Render, deploy, revoke the old one                                                                                                                        |
| `SESSION_SECRET` may have leaked | Generate a new one and deploy. All visitors start with an empty session                                                                                                                   |
| The domain must go               | Delete only the CNAME of this subdomain, and the domain in Render                                                                                                                         |
| The data is damaged              | Restore a branch in Neon to an earlier time, or create an empty database and run step 3. Only demo conversations are lost                                                                 |
| Before a migration               | Create a branch in Neon as a backup, or use `pg_dump` with the direct address                                                                                                             |

| What visitors see when …            |                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------- |
| The service sleeps                  | The loading page of Render, then the demo. Connections of visitors to their own provider are gone |
| The database sleeps                 | The first request takes longer. The app waits up to 10 seconds                                    |
| The database is not reachable       | Pages load, chat and lists show an error. Paid modes refuse, because nothing can be counted       |
| An allowance of the host is used up | Nothing, until the next month or an upgrade. A recording on another site can fill the gap         |
| OpenRouter or Turnstile is down     | The demo works. The paid mode shows the reason                                                    |

### Emergency stop without a checkout

In the SQL editor of Neon. It does the same as `pnpm ai:access stop all`:

```sql
INSERT INTO ai_switches (scope, reason, until, updated_at)
VALUES ('all', 'stopped by the owner', NULL, now())
ON CONFLICT (scope) DO UPDATE SET until = NULL, updated_at = now();
```

## Daily upkeep

After a start and with the first request of a new day, the API adds the missing free slots for the next 14 days and deletes

- conversations, prepared actions and tool records after 30 days, and visitors with their bookings after 30 days without a visit;
- old slots that nobody booked;
- expired rate limits, and records of paid requests after 62 days.

A database lock keeps two processes from doing it at the same time. Existing bookings are never changed. By hand, with `DATABASE_URL` of the site:

```bash
pnpm --filter @careguide/database db:purge
```

### Storage

A new database takes 11 MB. In the browser tests one turn took about 4 KB, indexes included (429 turns). 1,000 turns a day, kept for 30 days, would be about 130 MB, well below the 1 GB of the free plan. Real conversations may be longer.

### What is stored and logged

Conversations, bookings and orders of a random visitor id are in the database. Addresses are stored only as keyed hashes that change every day. The logs contain error types and the results of the upkeep: no messages, names, addresses, cookies or keys.

## Run the image on your computer

```bash
docker build -t domainpilot:local .
```

```bash
docker run --rm --memory 512m --memory-swap 512m --cpus 0.5 -p 10000:10000 \
  --add-host host.docker.internal:host-gateway \
  -e DATABASE_URL=postgresql://careguide:careguide@host.docker.internal:54329/careguide \
  -e SESSION_SECRET=only-for-this-try -e WEB_ORIGIN=http://localhost:10000 \
  -e NODE_ENV=development domainpilot:local
```

Open http://localhost:10000. The database is the one of `pnpm demo`. `NODE_ENV=development` is only for this try without HTTPS; the browser would not keep the session cookie otherwise.

## Measurements

Measured on 22 and 23 December 2026 with [`scripts/test-image.mjs`](../scripts/test-image.mjs) in Docker on an Intel Mac: 512 MB without swap, 0.1 of a processor, a new database, public mode. **This is a local test, not a deployment.** Processors and network of the real host differ.

| Measurement                                     | Result                          |
| ----------------------------------------------- | ------------------------------- |
| Image                                           | 130 MB, compressed              |
| Start until ready                               | 86 to 126 seconds in three runs |
| Memory when idle                                | 219 to 240 MB                   |
| Highest memory, with two chats at the same time | **269 MB** of 512 MB            |
| First page after the start, then again          | 5 to 6 s, then 0.3 to 0.5 s     |
| Chat: first part, whole answer                  | 1.6 to 3 s, 2.9 to 4.9 s        |
| Two chats at the same time: whole answers       | 2.2 to 3.2 s                    |

After a sleep, a visitor may therefore wait for one to two minutes. A larger plan mainly buys a site that is always on.

The same script checks that the image contains no key, test or private file, that the web process has no secret, that a reply streams through the web app, and that the container stops cleanly and ends when one process dies:

```bash
node scripts/test-image.mjs domainpilot:local
```

## Review before the change

What stood in the way of a public site at commit `d5ec5d5`, and what was done. "Test" names where it is checked.

| Severity | Finding                                                                                             | Where                                                                  | Change                                                                              | Test                                   |
| -------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------- |
| High     | Limits only in memory: a restart or a second process started over, and nothing limited a paid model | `apps/api/src/app.module.ts:41`, `packages/ai/src/llm/provider.ts:303` | Ledger and limits in PostgreSQL, checked before each request                        | `ledger`, `sponsored`, `byok`          |
| High     | Behind the proxy every visitor had the same address, so limits hit everybody at once                | `apps/api/src/app.module.ts:80`                                        | Address from the right end of `X-Forwarded-For`, only with a configured proxy count | `access.test.ts`, `public`             |
| High     | A request without a cookie wrote a user row before any limit, also for public pages                 | `apps/api/src/common/session.ts:67`                                    | Public reads create no session; new sessions are limited first                      | `public`                               |
| Medium   | No check where a write comes from; only `SameSite=Lax`                                              | `apps/api/src/main.ts:18`                                              | Origin check for all writes, CSRF token for the AI modes, `__Host-` cookie          | `public`, `sponsored`                  |
| Medium   | API description, single evaluation cases and the outage simulation were public                      | `main.ts:32`, `evaluations.controller.ts:39`                           | Off in `PUBLIC_MODE`; the start fails with unsafe settings                          | `public`, `access.test.ts`             |
| Medium   | `/api/ready` returned 200 without data, and published counts                                        | `health.controller.ts:37`                                              | 503 with missing data; the public reply has no details                              | `public`                               |
| Medium   | No rule for scripts in the browser                                                                  | `apps/web/next.config.ts:20`                                           | Content Security Policy with a nonce                                                | `e2e/pages.spec.ts`                    |
| Medium   | Free slots ended after 14 days, and old data stayed until somebody ran a script                     | `packages/database/src/purge.ts:9`                                     | Daily upkeep by the API                                                             | `public`                               |
| Medium   | The API read `.env` with every `NODE_ENV`                                                           | `apps/api/src/main.ts:8`                                               | Not in tests and production. The image contains no `.env`                           | `Dockerfile`, harness                  |
| Low      | Two first requests at the same time created two sessions                                            | `apps/web/src/lib/api.ts:28`                                           | The first request goes alone                                                        | `e2e/pages.spec.ts`                    |
| Low      | Next.js cut a reply after 30 silent seconds                                                         | `apps/web/next.config.ts:17`                                           | 90 seconds; the API ends a turn after 60                                            | Tried by hand with a slow local server |

All possible requests to outside services: the planner, its repair and the answer (`packages/ai/src/agent/graph.ts`), the embeddings of a question (`packages/ai/src/rag/embeddings.ts`), and for the AI modes the sign-in, key check and Turnstile (`apps/api/src/access/upstream.ts`). In the public default none of them is active.
