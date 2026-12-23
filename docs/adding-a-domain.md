# Add a domain

A domain is a TypeScript module that is compiled into the server. The chat pipeline (streaming, persistence, budgets, evidence check, confirmations, evaluation) is shared, and everything about one business sits behind [`DomainModule`](../packages/ai/src/agent/domain.ts). Domains are never loaded from a request, a document or a model reply. [`domains/store`](../packages/ai/src/domains/store) is the smaller of the two examples to copy from.

## 1. Register it

1. Add the id to `DOMAIN_IDS` in `packages/shared/src/schemas.ts`. TypeScript then lists what is missing: the dictionaries, icon and navigation of the web app, and the search vocabulary in `packages/ai/src/rag/corpus.ts`.
2. Create `packages/ai/src/domains/<id>/` and add the module to `createDomainRegistry`.
3. Put records in their own tables through an additive migration. Give private records an owner and filter by it in `packages/domain`, not in the tool.

## 2. A typed tool

```ts
getStoreHours: defineTool({
  description: 'Opening hours of one demo shop.',
  input: z.object({ shop: z.enum(['hanoi', 'da-nang']) }).strict(),
  effect: 'read',
  status: 'searching_products',
  lookup: true,
  async execute({ shop }) {
    const hours = await shops.hours(shop);
    return { raw: hours, modelOutput: hours, cards: [{ type: 'hours', data: hours }] };
  },
}),
```

- The catalogue is the allowlist. The model sees these tools only, and the server runs no other.
- `effect` is `read` or `prepare`. A tool never changes data. For a change, return a review card with a single-use token from `Confirmations` and add an endpoint that the user's click calls, as `prepareReturn` and `POST /api/store/confirmations` do.
- Take the user from `ctx.userId`, never from an argument.
- Add the card's Zod schema to `cards`. Card data is checked against it before it reaches the browser, and unknown cards are rejected. Render it in `message-view.tsx`.

The module also needs rules (`plan`) for mock mode and for fallback, and fixed replies in both languages.

## 3. A document

`data/knowledge-base/store/opening-hours.en.md`, plus a `.vi.md` twin:

```md
---
title: Opening hours
docType: general
language: en
clinic: null
---

# Opening hours

## Hanoi

The Hanoi shop is open from 9:00 to 18:00, Monday to Saturday.
```

The folder decides the domain, and `STORE_DOC_TYPES` in `packages/shared/src/schemas.ts` lists the types that it accepts. Run `pnpm ai:ingest`. Searches, citations and document pages are filtered by domain before anything is ranked. Keep prices, stock and personal records out of documents: they belong in tables.

## 4. An evaluation case

`evaluations/datasets/store/agent.json`. Write the label before you run it:

```json
{
  "id": "s-hours-en-01",
  "language": "en",
  "category": "policy",
  "turns": [{ "text": "When is the Hanoi shop open?" }],
  "expect": { "tools": ["searchKnowledgeBase"], "citations": ["store/opening-hours"] }
}
```

Also add a question that uses the same words but belongs to the other domain. Then run:

```bash
pnpm ai:evaluate --domain store --suite agent --no-save
```

## 5. Check the boundary

Extend `apps/api/test/domains.int.test.ts`: a conversation keeps its domain, buttons and tokens of another domain are rejected, and a document cannot be opened through the wrong domain.
