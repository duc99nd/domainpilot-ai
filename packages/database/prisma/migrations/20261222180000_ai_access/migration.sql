-- Invitations, spending ledger, emergency stops and persistent rate limits of the AI modes.
-- Additive: existing conversations get a null "ai_route", which means the demo mode.
--
-- Rollback (deploy the previous release first):
--   DROP TABLE "ai_dispatches", "ai_turns", "ai_invitations", "ai_switches", "rate_windows";
--   ALTER TABLE "conversations" DROP COLUMN "ai_route";
-- Dropping the ledger forgets what was spent this month: pause the paid modes before that.

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "ai_route" TEXT;

-- CreateTable
CREATE TABLE "ai_invitations" (
    "id" UUID NOT NULL,
    "code_digest" TEXT NOT NULL,
    "label" TEXT,
    "turn_limit" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "redeemed_at" TIMESTAMPTZ(3),
    "redeemed_by" UUID,
    "redeemed_ip_id" TEXT,
    "grant_expires_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_invitations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_invitations_turn_limit" CHECK ("turn_limit" BETWEEN 1 AND 20)
);

-- CreateTable
CREATE TABLE "ai_turns" (
    "id" UUID NOT NULL,
    "payer" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "client_turn_id" UUID NOT NULL,
    "input_digest" TEXT NOT NULL,
    "invitation_id" UUID,
    "connection_id" TEXT,
    "ip_id" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "lease_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "counted_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_turns_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_turns_payer" CHECK (
        ("payer" = 'owner' AND "invitation_id" IS NOT NULL AND "connection_id" IS NULL)
        OR ("payer" = 'visitor' AND "connection_id" IS NOT NULL AND "invitation_id" IS NULL)
    )
);

-- CreateTable
CREATE TABLE "ai_dispatches" (
    "id" UUID NOT NULL,
    "turn_id" UUID NOT NULL,
    "payer" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "ip_id" TEXT NOT NULL,
    "connection_id" TEXT,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "reserved_nano" BIGINT NOT NULL,
    "cost_nano" BIGINT,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "settled_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_dispatches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_dispatches_payer" CHECK ("payer" IN ('owner', 'visitor')),
    CONSTRAINT "ai_dispatches_status" CHECK ("status" IN ('RESERVED', 'SETTLED', 'UNKNOWN', 'RELEASED')),
    CONSTRAINT "ai_dispatches_amounts" CHECK ("reserved_nano" >= 0 AND "cost_nano" >= 0),
    -- A cost is recorded exactly when it is known.
    CONSTRAINT "ai_dispatches_cost" CHECK (("status" = 'SETTLED') = ("cost_nano" IS NOT NULL))
);

-- CreateTable
CREATE TABLE "ai_switches" (
    "scope" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "until" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_switches_pkey" PRIMARY KEY ("scope")
);

-- CreateTable
CREATE TABLE "rate_windows" (
    "bucket" TEXT NOT NULL,
    "start_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "rate_windows_pkey" PRIMARY KEY ("bucket","start_at")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_invitations_code_digest_key" ON "ai_invitations"("code_digest");

-- CreateIndex
CREATE INDEX "ai_invitations_redeemed_by_idx" ON "ai_invitations"("redeemed_by");

-- CreateIndex
CREATE INDEX "ai_invitations_grant_expires_at_idx" ON "ai_invitations"("grant_expires_at");

-- CreateIndex
CREATE INDEX "ai_turns_invitation_id_idx" ON "ai_turns"("invitation_id");

-- CreateIndex
CREATE INDEX "ai_turns_started_at_idx" ON "ai_turns"("started_at");

-- CreateIndex
CREATE UNIQUE INDEX "ai_turns_user_id_client_turn_id_key" ON "ai_turns"("user_id", "client_turn_id");

-- CreateIndex
CREATE INDEX "ai_dispatches_payer_created_at_idx" ON "ai_dispatches"("payer", "created_at");

-- CreateIndex
CREATE INDEX "ai_dispatches_turn_id_idx" ON "ai_dispatches"("turn_id");

-- CreateIndex
CREATE INDEX "ai_dispatches_connection_id_idx" ON "ai_dispatches"("connection_id");

-- CreateIndex
CREATE INDEX "rate_windows_ends_at_idx" ON "rate_windows"("ends_at");
