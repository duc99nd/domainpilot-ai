-- Adds the assistant domain to every record that a conversation can reach.
-- Additive: existing rows and code that does not know the column keep working.

ALTER TABLE "conversations" ADD COLUMN "domain" TEXT;
ALTER TABLE "pending_actions" ADD COLUMN "domain" TEXT;
ALTER TABLE "tool_executions" ADD COLUMN "domain" TEXT;
ALTER TABLE "knowledge_documents" ADD COLUMN "domain" TEXT;
ALTER TABLE "evaluation_runs" ADD COLUMN "domain" TEXT;

-- Explicit backfill: healthcare was the only domain before this migration.
UPDATE "conversations" SET "domain" = 'healthcare' WHERE "domain" IS NULL;
UPDATE "pending_actions" SET "domain" = 'healthcare' WHERE "domain" IS NULL;
UPDATE "tool_executions" SET "domain" = 'healthcare' WHERE "domain" IS NULL;
UPDATE "knowledge_documents" SET "domain" = 'healthcare' WHERE "domain" IS NULL;
UPDATE "evaluation_runs" SET "domain" = 'healthcare' WHERE "domain" IS NULL;

-- The default keeps the previous release able to write after a rollback of the code.
ALTER TABLE "conversations" ALTER COLUMN "domain" SET DEFAULT 'healthcare', ALTER COLUMN "domain" SET NOT NULL;
ALTER TABLE "pending_actions" ALTER COLUMN "domain" SET DEFAULT 'healthcare', ALTER COLUMN "domain" SET NOT NULL;
ALTER TABLE "tool_executions" ALTER COLUMN "domain" SET DEFAULT 'healthcare', ALTER COLUMN "domain" SET NOT NULL;
ALTER TABLE "knowledge_documents" ALTER COLUMN "domain" SET DEFAULT 'healthcare', ALTER COLUMN "domain" SET NOT NULL;
ALTER TABLE "evaluation_runs" ALTER COLUMN "domain" SET DEFAULT 'healthcare', ALTER COLUMN "domain" SET NOT NULL;

DROP INDEX "conversations_user_id_updated_at_idx";
CREATE INDEX "conversations_user_id_domain_updated_at_idx" ON "conversations"("user_id", "domain", "updated_at");
DROP INDEX "knowledge_documents_doc_type_language_idx";
CREATE INDEX "knowledge_documents_domain_doc_type_language_idx" ON "knowledge_documents"("domain", "doc_type", "language");
