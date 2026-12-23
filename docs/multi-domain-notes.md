# The multi-domain change: migrations and rollback

## What changed

- The healthcare assistant became one of two modules behind a typed registry. Both use the same graph, streaming, persistence and confirmation code.
- A conversation gets its domain when it is created. The stored value wins over anything a client sends later, and a mismatch is an error.
- Search, citations, document pages, history, traces, pending actions and evaluation runs carry the domain and are filtered by it.
- The store has its own tables, tools, cards, policy documents and evaluation dataset.
- New sessions start in English. An explicit choice of Vietnamese is kept.

This separates two public demos inside one deployment. It is not multi-tenancy: there are no accounts, and the domain selector is not an access control.

## Migrations

| Migration                          | Effect                                                                                                                                                         |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261222140000_assistant_domains` | Adds `domain` to conversations, pending actions, tool executions, documents and evaluation runs. Existing rows become `healthcare`, which is also the default. |
| `20261222150000_store_support`     | Adds the store tables, one enum for order status and the value `RETURN` to `PendingActionKind`.                                                                |

Both only add things. Run `pnpm db:migrate`, `pnpm db:seed` and `pnpm ai:ingest`; each can be repeated.

## Rollback

1. Deploy the previous release. It can run on the new schema, because every new column has a default and it ignores the new tables. **Do step 2 at once:** the previous release does not filter by domain, so until then it would also search the store documents and list store conversations.
2. Remove the store data:

   ```sql
   DELETE FROM "conversations" WHERE "domain" = 'store';
   DELETE FROM "pending_actions" WHERE "domain" = 'store';
   DELETE FROM "knowledge_documents" WHERE "domain" = 'store';
   DELETE FROM "evaluation_runs" WHERE "domain" = 'store';
   ```

3. Optional: drop the store tables with the SQL in the header of the second migration. PostgreSQL cannot remove the enum value `RETURN`; it stays unused.
