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

If step 4 cannot be written, for example because the database is away for a moment, the result is kept in memory and its payer sends nothing until it is stored. After a crash the full reservation remains.

A turn of a visitor's account also keeps the consent that it started with. The credential is asked for again right before step 3, so a disconnect, an expiry, or another model or amount stops the turn that is running.

## Limits

They can be lowered in `.env`, not raised above these values.

|                       | Live AI                                                                                                                                                                                                                    | Your own key                                                    |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Turns                 | 5 per invitation, 10 per address and UTC day                                                                                                                                                                               | No limit of its own                                             |
| Requests to the model | 50 per UTC day and 500 per UTC month, all users                                                                                                                                                                            | 20 per connection, 40 per session or address and UTC day        |
| Money                 | Monthly budget of the owner, **0** by default                                                                                                                                                                              | Limit confirmed by the visitor, **0** by default, at most 1 USD |
| Both                  | 3 requests per turn · at most 4,096 input tokens (see below) and 512 output tokens per request · 1,000 characters per message · 5 messages per minute and session, 10 per address · 1 running turn per session, 2 in total |

- **A turn** is one message. It counts when its first request is sent, however many follow. Buttons, safety rules and answers of the rules cost no turn. Asking for another answer costs one, and the button says so.
- **A reply that is stopped or fails after it was sent still counts**, because the provider may charge for it.
- **An invitation is only accepted if the limits still have room for all its turns.** Otherwise the code stays unused. The limits per address start again at midnight UTC, when addresses also get a new pseudonym: a turn that is running then stops, and turns promised to the same address on the day before are not counted.
- **Input tokens are bounded by a rule**, because the tokenizers of the models are not public or need too much memory here. Text that a visitor typed counts as one token per byte, which no tokenizer exceeds. The prompts and tool schemas of this repository count as 3.5 bytes per token (4.2 measured), other text as 2 (2.3 measured in Vietnamese). `tokens.test.ts` compares the rule with two public tokenizers. A long message leaves no room for the history or is answered by the rules. If a provider still reports more, its payments stop.
- **The cost does not depend on that rule.** A reservation assumes one token per byte for the whole request.
- Without a verified client address, all visitors share the limits per address. See `TRUSTED_PROXY_HOPS` in the [deployment guide](deployment.md#client-addresses).

## Invitations

![The last free turn is used, the chat says so and offers the demo, and the demo answers the same question.](screenshots/ai-mode-invitation.gif)

_Recorded with a stand-in for the provider. The first reply is simulated, not the output of a model._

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

**The server stops Live AI by itself** when the provider refuses the key or the payment, reports no usage, answers with another model, or reports more tokens or a higher cost than was reserved. It then waits for `resume`. After an overload, an outage or a request that the provider does not accept it pauses for some minutes only. A message that the provider refuses because of its content stops nobody.

### Requests without a confirmed cost

After Stop, a timeout or a broken connection nobody here knows whether the provider charged. Such a request counts with its full reservation. When ten of them are open in a month, Live AI stops until the owner has looked at them:

```bash
pnpm ai:access unresolved                          # what is open, and for how much at most
pnpm ai:access reconcile <id> --usd 0.0004         # the cost that the provider shows, 0 for a refused request
pnpm ai:access reconcile all                       # accept the full reservations as the cost
```

### Failures of a visitor's account

They concern that connection alone.

| What happened                                                   | What follows                                                     |
| --------------------------------------------------------------- | ---------------------------------------------------------------- |
| The provider refuses the credential                             | It is dropped at once. The visitor has to connect again          |
| The limit or the credit at the provider is used up              | The connection ends                                              |
| More tokens, a higher cost or another model than expected       | The connection ends                                              |
| The cost is unknown: timeout, broken connection, missing report | The visitor sees the open amount and has to allow requests again |
| Too many requests                                               | A pause, as long as the provider asks for                        |
| The content of one message is refused                           | The rules answer that message                                    |

## Your own key

**On a public site** visitors sign in at OpenRouter (OAuth with PKCE). OpenRouter creates a key for this app; the visitor sees and can change its limit and lifetime there. The app proposes 1 USD and one hour.

**On your own computer** `AI_BYOK_MANUAL_KEYS=true` also shows a field for a pasted key. It cannot be combined with `PUBLIC_MODE` or Turnstile: OpenAI advises against giving a key to somebody else's site, and a form for keys should not share its page with a third-party script.

What happens to a credential:

- It stays in the memory of the API process: 15 minutes without use, 30 minutes at most, 100 connections in total. It is never written to the database, a file, a cookie, the browser storage or a log, and never sent back to the browser.
- Disconnecting, connecting again, a refused key, an unexpected cost or a restart drops it. Running requests are cancelled. JavaScript cannot promise to overwrite the memory.
- **Disconnecting does not revoke the key.** The page links to the provider, where the visitor can.
- A restart, or the sleep of a free host, ends every connection. More than one instance would need sticky sessions; the app is meant to run once.
- The limit covers requests of this app only, not other uses of the account.
- **The key needs a spending limit at the provider** with enough left for the amount that the visitor accepts. The server checks it when the visitor accepts, and again after five minutes. OpenAI has no documented way to ask for it, so OpenAI is offered only with `AI_BYOK_WITHOUT_PROVIDER_LIMIT=true`, which a public site refuses.

Connecting and testing call no model. A test asks the provider whether it accepts the key, and says nothing about the quality of answers. Paid requests start only after the visitor has chosen a model and an amount and has ticked the consent.

A new payer, model or connection starts an empty conversation. Older ones stay readable; their text is not sent to the new provider.

## Supported providers

| Provider          | Public site  | Own installation    | State                                                                                                                                 |
| ----------------- | ------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| OpenRouter        | Sign-in      | Sign-in or key      | Tested with a stand-in                                                                                                                |
| OpenAI            | Not offered  | Key, if switched on | Tested with a stand-in. No sign-in for other sites and no way to read the limit of a key is documented                                |
| Own gateway       | Live AI only | Live AI only        | Tested with a stand-in. Never offered to visitors                                                                                     |
| Gemini, Anthropic | Not offered  | Not offered         | No integration for visitors. Claude Haiku is available through OpenRouter                                                             |
| Ollama            | Not offered  | Not offered         | The app does not connect to devices of visitors. Developers can use it as an [OpenAI-compatible provider](../README.md#configuration) |

| Model                                     | Input, USD per million tokens | Output | Checked on  |
| ----------------------------------------- | ----------------------------- | ------ | ----------- |
| `openai/gpt-6-luna` (OpenRouter)          | 0.125                         | 0.50   | 23 Dec 2026 |
| `gpt-6-luna` (OpenAI)                     | 0.25                          | 0.50   | 23 Dec 2026 |
| `anthropic/claude-haiku-5.5` (OpenRouter) | 0.125                         | 0.50   | 23 Dec 2026 |

Sources: [OpenRouter model list](https://openrouter.ai/api/v1/models), [OpenAI prices](https://developers.openai.com/api/docs/pricing). The input price is the one for writing to the cache, the highest that applies; plain input was listed at 0.10. OpenAI lists 0.125 for writing for 30 minutes and 0.25 for 12 hours; the higher one is used, although the app asks for neither. Prices are part of the code, in [`catalog.ts`](../packages/ai/src/llm/catalog.ts). **After 90 days without a review the models switch themselves off**, and a test with that name fails.

## What it can cost

At the OpenRouter prices, one request can cost at most about 0.0020 USD (13 KB of text and 512 output tokens). A typical one in the tests, with 1,000 input and 40 output tokens, would cost about 0.00015 USD.

| Case                        | Highest cost for the owner                                      |
| --------------------------- | --------------------------------------------------------------- |
| Demo only                   | 0                                                               |
| One invitation              | 0.03 USD (15 requests at the highest price)                     |
| Live AI, all limits used    | 1.00 USD per month (500 requests), or the budget if it is lower |
| Visitors with their own key | 0 for the model. The hosting carries the traffic                |

These are calculations from the price list, not invoices.

## Before you switch a mode on

**Live AI**

1. Create a separate key for this site, with a spending limit at the provider and without automatic top-up. For OpenRouter the limit must not be higher than `SPONSORED_MONTHLY_BUDGET_USD`, and it may reset monthly or never: a limit of 1 USD per day allows 31 USD per month. The server asks for the limit and the rest at most once a minute, and keeps the mode off if they do not fit, if they cannot be read, or for a management key. A gateway cannot be asked; you confirm its limit with `SPONSORED_HARD_CAP_CONFIRMED=true`.
2. A gateway may charge in credits of its own. Convert its prices to US dollars per million tokens yourself, rounding up, and note the date.
3. Set `SPONSORED_*`, a budget above 0 and, on a public site, both Turnstile keys. Then set `AI_SPONSORED_ENABLED=true`.
4. Redeem an invitation of your own and compare `pnpm ai:access report` with the page of the provider.

**Your own key**

1. Read the current terms of OpenRouter for apps that use its sign-in.
2. Check that `https://<your host>/api/ai/byok/callback` is reached after a sign-in.
3. Set both Turnstile keys and `AI_BYOK_ENABLED=true`. No key of the owner is needed.

## Try it without paying

You need the database that `pnpm demo` prepares, and no key at all. Stop `pnpm demo` with Ctrl+C first: it uses the same ports, and the database keeps running. Then open three terminals. The first one starts a stand-in for OpenRouter, OpenAI and Turnstile on this computer:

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
AI_BYOK_ENABLED=true AI_BYOK_MANUAL_KEYS=true AI_BYOK_WITHOUT_PROVIDER_LIMIT=true \
node apps/api/dist/main.js
```

In the third, start the web app with `pnpm --filter @careguide/web dev`. Create a code in a fourth with `pnpm ai:access issue`, and open http://127.0.0.1:3000/settings. Any made-up text works as a key, for example `sk-fake-visitor`.

## Where it is in the code

| Part                                       | File                                                                                                                               |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Providers, models, prices                  | `packages/ai/src/llm/catalog.ts`                                                                                                   |
| Transport with reservation and settlement  | `packages/ai/src/llm/metered.ts`                                                                                                   |
| Invitations, limits, stops                 | `apps/api/src/access/ledger.ts`                                                                                                    |
| Credentials in memory, sign-in             | `apps/api/src/access/vault.ts`, `oauth.ts`                                                                                         |
| Who pays for a request                     | `apps/api/src/access/access.service.ts`                                                                                            |
| Budget and key of the owner                | `apps/api/src/access/sponsor.ts`                                                                                                   |
| Consent and failures of visitors' accounts | `apps/api/src/access/connections.ts`                                                                                               |
| Limits at the provider                     | `apps/api/src/access/provider-limits.ts`                                                                                           |
| Results that could not be stored           | `apps/api/src/access/outbox.ts`                                                                                                    |
| Settings page and switcher                 | `apps/web/src/components/ai/`                                                                                                      |
| Tests                                      | `apps/api/test/{access,sponsored,byok,ledger}.int.test.ts`, `packages/ai/src/llm/{metered,tokens}.test.ts`, `e2e/ai-modes.spec.ts` |
