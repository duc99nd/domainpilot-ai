# AI modes: who pays, and how that is enforced

The assistant has three modes. A visitor always starts in the first one and changes only by choosing another.

| Mode             | Who pays                               | Needs                                | Default |
| ---------------- | -------------------------------------- | ------------------------------------ | ------- |
| **Demo**         | Nobody. Rules answer, nothing is sent  | Nothing                              | On      |
| **Live AI**      | The owner of the site, within a budget | An invitation code: 5 turns, 15 min  | Off     |
| **Your own key** | The visitor, through their own account | A connection and an explicit consent | Off     |

No mode ever replaces another one. A refused or failed request ends with a reason, or with an answer of the rules that says so. It never moves on to the other payer.

> Everything here has been tested with stand-ins for the providers, the sign-in and Turnstile. No request to a real provider has been made. [What to check first](#before-you-switch-a-mode-on).

## How a paid request travels

```mermaid
flowchart LR
  B["Browser: mode, turn id,<br/>opaque connection id"] -->|same origin| N[Next.js]
  N --> A["API: who pays?<br/>provider, model and price<br/>come from the server"]
  A --> L[("PostgreSQL<br/>invitations, turns,<br/>requests, limits")]
  A --> G[Agent: plan, repair, answer]
  G --> T["Metered transport"]
  T -->|"1. reserve"| L
  T -->|"2. one request, fixed address"| P[Provider]
  P -->|"3. usage"| T
  T -->|"4. settle"| L
  V["Memory of the process:<br/>visitor credentials"] --> T
```

The transport sits below the SDK, so it sees every request that would leave the server. For each one it

1. builds the body again from the fields that it knows, with the model, the routing and the output limit of the catalog;
2. asks the ledger for a reservation of the highest possible cost. The ledger checks limits, budget, invitation, connection and emergency stop at that moment, also for the second and third request of a turn;
3. adds the credential and sends the request once: no retry, no redirect, no other address;
4. records the reported cost. If the provider reports none, the full reservation stays spent.

## Limits

They can be lowered in `.env`, not raised above these values.

|                       | Live AI                                                                                                                                                                                               | Your own key                                                    |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Turns                 | 5 per invitation, 10 per address and UTC day                                                                                                                                                          | No limit of its own                                             |
| Requests to the model | 50 per UTC day and 500 per UTC month, all users                                                                                                                                                       | 20 per connection, 40 per session or address and UTC day        |
| Money                 | Monthly budget of the owner, **0** by default                                                                                                                                                         | Limit confirmed by the visitor, **0** by default, at most 1 USD |
| Both                  | 3 requests per turn · about 4,096 input and 512 output tokens per request · 1,000 characters per message · 5 messages per minute and session, 10 per address · 1 running turn per session, 2 in total |

- **A turn** is one message. It counts when its first request is sent, however many follow. Buttons, safety rules and answers of the rules cost no turn. Asking for another answer costs one, and the button says so.
- **A reply that is stopped or fails after it was sent still counts**, because the provider may charge for it.
- **An invitation is only accepted if the limits still have room for all its turns.** Otherwise the code stays unused.
- **Input tokens are estimated**, because the tokenizers of the models are not public or need too much memory here. The cost is not: a reservation assumes one token per byte, which no tokenizer exceeds.
- Without a verified client address, all visitors share the limits per address. See `TRUSTED_PROXY_HOPS` in the [deployment guide](deployment.md#client-addresses).

## Invitations

```bash
pnpm ai:access issue --label "Friday demo" --days 7
```

The code is shown once. Only its SHA-256 digest is stored. Send it privately, not in a link: a link ends up in histories and logs.

```mermaid
stateDiagram-v2
  [*] --> Open: issue
  Open --> Active: redeemed once, 15 minutes start
  Open --> Expired: not used in time
  Active --> Exhausted: fifth turn sent
  Active --> Expired: 15 minutes over
  Open --> Revoked
  Active --> Revoked: the next request is refused
```

An invitation belongs to the session that redeemed it. Reloading, other tabs, another language or domain, and a restart of the server do not change the count.

| Command                                       | Effect                                                     |
| --------------------------------------------- | ---------------------------------------------------------- |
| `pnpm ai:access list`                         | Invitations, used turns and state                          |
| `pnpm ai:access revoke <id>`                  | Ends one invitation, also during an answer                 |
| `pnpm ai:access stop [all\|owner\|visitor]`   | Emergency stop. Applies to the next request, within a turn |
| `pnpm ai:access resume [all\|owner\|visitor]` | Ends the stop, also one that the server set by itself      |
| `pnpm ai:access report`                       | Requests and costs by payer, open stops                    |

The commands talk to the database in `DATABASE_URL`. The first line of the output names it: **check that it is the one of the site**, because a checkout also reads its own `.env`. They need a built checkout; the first call builds it if necessary. There is no administration page that somebody could find.

**The server stops Live AI by itself** when the provider refuses the key or the payment, reports no usage, answers with another model, or charges more than the reservation. It then waits for `resume`. After an overload it pauses for a short time only. A failure of a visitor's account affects that connection alone.

## Your own key

**On a public site** visitors sign in at OpenRouter (OAuth with PKCE). OpenRouter creates a key for this app; the visitor sees and can change its limit and lifetime there. The app proposes 1 USD and one hour.

**On your own computer** `AI_BYOK_MANUAL_KEYS=true` also shows a field for a pasted key. It cannot be combined with `PUBLIC_MODE` or Turnstile: OpenAI advises against giving a key to somebody else's site, and a form for keys should not share its page with a third-party script.

What happens to a credential:

- It stays in the memory of the API process: 15 minutes without use, 30 minutes at most, 100 connections in total. It is never written to the database, a file, a cookie, the browser storage or a log, and never sent back to the browser.
- Disconnecting, connecting again, a refused key or a restart drops it and cancels running requests. JavaScript cannot promise to overwrite the memory.
- **Disconnecting does not revoke the key.** The page links to the provider, where the visitor can.
- A restart, or the sleep of a free host, ends every connection. More than one instance would need sticky sessions; the app is meant to run once.
- The limit covers requests of this app only, not other uses of the account.

Connecting and testing call no model. A test asks the provider whether it accepts the key, and says nothing about the quality of answers. Paid requests start only after the visitor has chosen a model and an amount and has ticked the consent.

A new payer, model or connection starts an empty conversation. Older ones stay readable; their text is not sent to the new provider.

## Supported providers

| Provider          | Public site  | Own installation | State                                                                                                                                               |
| ----------------- | ------------ | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenRouter        | Sign-in      | Sign-in or key   | Tested with a stand-in                                                                                                                              |
| OpenAI            | Not offered  | Key              | Tested with a stand-in. No sign-in for other sites is documented                                                                                    |
| Own gateway       | Live AI only | Live AI only     | Tested with a stand-in. Never offered to visitors                                                                                                   |
| Gemini, Anthropic | Not offered  | Not offered      | No integration for visitors. Claude Haiku is available through OpenRouter                                                                           |
| Ollama            | Not offered  | Not offered      | The app does not connect to devices of visitors. Developers can use it as an [OpenAI-compatible provider](../README.md#using-a-real-model-optional) |

| Model                                                   | Input, USD per million tokens | Output | Checked on  |
| ------------------------------------------------------- | ----------------------------- | ------ | ----------- |
| `openai/gpt-6-luna` (OpenRouter), `gpt-6-luna` (OpenAI) | 0.125                         | 0.50   | 22 Dec 2026 |
| `anthropic/claude-haiku-5.5` (OpenRouter)               | 0.125                         | 0.50   | 22 Dec 2026 |

Sources: [OpenRouter model list](https://openrouter.ai/api/v1/models), [OpenAI prices](https://developers.openai.com/api/docs/pricing). The input price is the one for writing to the cache, the highest that applies; plain input was listed at 0.10. Prices are part of the code, in [`catalog.ts`](../packages/ai/src/llm/catalog.ts). **After 90 days without a review the models switch themselves off.**

## What it can cost

At these prices, one request can cost at most about 0.0024 USD (16 KB of text and 512 output tokens). A typical one in the tests, with 1,000 input and 40 output tokens, would cost about 0.00015 USD.

| Case                        | Highest cost for the owner                                      |
| --------------------------- | --------------------------------------------------------------- |
| Demo only                   | 0                                                               |
| One invitation              | 0.04 USD (15 requests at the highest price)                     |
| Live AI, all limits used    | 1.20 USD per month (500 requests), or the budget if it is lower |
| Visitors with their own key | 0 for the model. The hosting carries the traffic                |

These are calculations from the price list, not invoices.

## Before you switch a mode on

**Live AI**

1. Create a separate key for this site, with a spending limit at the provider and without automatic top-up. For OpenRouter the server checks that the key has a limit and refuses to work otherwise. For a gateway it cannot check; you confirm it with `SPONSORED_HARD_CAP_CONFIRMED=true`.
2. A gateway may charge in credits of its own. Convert its prices to US dollars per million tokens yourself, rounding up, and note the date.
3. Set `SPONSORED_*`, a budget above 0 and, on a public site, both Turnstile keys. Then set `AI_SPONSORED_ENABLED=true`.
4. Redeem an invitation of your own and compare `pnpm ai:access report` with the page of the provider.

**Your own key**

1. Read the current terms of OpenRouter for apps that use its sign-in.
2. Check that `https://<your host>/api/ai/byok/callback` is reached after a sign-in.
3. Set both Turnstile keys and `AI_BYOK_ENABLED=true`. No key of the owner is needed.

## Try it without paying

Two terminals, a database prepared by `pnpm demo`, and no key at all. The first command starts a stand-in for OpenRouter, OpenAI and Turnstile on this computer:

```bash
node --import tsx apps/api/test/fake-upstream.ts 4998
```

The second starts the API with all modes on. `NODE_ENV=test` ignores `.env` and sends every outside request to the stand-in:

```bash
NODE_ENV=test DATABASE_URL=postgresql://careguide:careguide@127.0.0.1:54329/careguide \
SESSION_SECRET=only-for-this-try AI_TEST_UPSTREAM=http://127.0.0.1:4998 \
WEB_ORIGIN=http://127.0.0.1:3000 \
AI_SPONSORED_ENABLED=true SPONSORED_PROVIDER=openrouter SPONSORED_MODEL=openai/gpt-6-luna \
SPONSORED_API_KEY=sk-fake SPONSORED_MONTHLY_BUDGET_USD=1 \
AI_BYOK_ENABLED=true AI_BYOK_MANUAL_KEYS=true \
node apps/api/dist/main.js
```

Start the web app with `pnpm --filter @careguide/web dev`, create a code with `pnpm ai:access issue`, and open http://127.0.0.1:3000/settings. Any made-up text works as a key, for example `sk-fake-visitor`.

## Where it is in the code

| Part                                      | File                                                                        |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| Providers, models, prices                 | `packages/ai/src/llm/catalog.ts`                                            |
| Transport with reservation and settlement | `packages/ai/src/llm/metered.ts`                                            |
| Invitations, limits, stops                | `apps/api/src/access/ledger.ts`                                             |
| Credentials in memory, sign-in            | `apps/api/src/access/vault.ts`, `oauth.ts`                                  |
| Who pays for a request                    | `apps/api/src/access/access.service.ts`                                     |
| Settings page and switcher                | `apps/web/src/components/ai/`                                               |
| Tests                                     | `apps/api/test/{sponsored,byok,ledger}.int.test.ts`, `e2e/ai-modes.spec.ts` |
