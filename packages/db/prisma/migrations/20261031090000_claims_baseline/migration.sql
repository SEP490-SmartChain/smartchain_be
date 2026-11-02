BEGIN;
-- AlterTable
ALTER TABLE "claims" ADD COLUMN     "contract_id" UUID,
ADD COLUMN     "created_by_platform_user_id" UUID,
ADD COLUMN     "created_by_seller_user_id" UUID,
ADD COLUMN     "decision_note" TEXT,
ADD COLUMN     "declared_cost_source" TEXT,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "fulfillment_item_id" UUID,
ADD COLUMN     "incident_type" TEXT,
ADD COLUMN     "investigation_completed_at" TIMESTAMPTZ(6),
ADD COLUMN     "investigation_note" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ALTER COLUMN "responsibility" DROP NOT NULL;

-- CreateTable
CREATE TABLE "claim_credit_intents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_credit_intents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_evidence" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "uploader_scope" "ActorScope" NOT NULL,
    "uploader_id" UUID NOT NULL,
    "object_key" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "file_size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "verified_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_commands" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "actor_scope" "ActorScope" NOT NULL,
    "actor_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_commands_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "claim_credit_intents_claim_id_key" ON "claim_credit_intents"("claim_id");

-- CreateIndex
CREATE INDEX "claim_credit_intents_completed_at_available_at_idx" ON "claim_credit_intents"("completed_at", "available_at");

-- CreateIndex
CREATE UNIQUE INDEX "claim_credit_intents_tenant_id_claim_id_key" ON "claim_credit_intents"("tenant_id", "claim_id");

-- CreateIndex
CREATE UNIQUE INDEX "claim_evidence_object_key_key" ON "claim_evidence"("object_key");

-- CreateIndex
CREATE INDEX "claim_evidence_tenant_id_claim_id_created_at_idx" ON "claim_evidence"("tenant_id", "claim_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "claim_evidence_tenant_id_id_key" ON "claim_evidence"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "claim_commands_tenant_id_claim_id_created_at_idx" ON "claim_commands"("tenant_id", "claim_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "claim_commands_tenant_id_id_key" ON "claim_commands"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_tenant_id_fulfillment_item_id_fkey" FOREIGN KEY ("tenant_id", "fulfillment_item_id") REFERENCES "fulfillment_order_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_tenant_id_contract_id_fkey" FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "seller_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_tenant_id_created_by_seller_user_id_fkey" FOREIGN KEY ("tenant_id", "created_by_seller_user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_created_by_platform_user_id_fkey" FOREIGN KEY ("created_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_credit_intents" ADD CONSTRAINT "claim_credit_intents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_credit_intents" ADD CONSTRAINT "claim_credit_intents_tenant_id_claim_id_fkey" FOREIGN KEY ("tenant_id", "claim_id") REFERENCES "claims"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_evidence" ADD CONSTRAINT "claim_evidence_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_evidence" ADD CONSTRAINT "claim_evidence_tenant_id_claim_id_fkey" FOREIGN KEY ("tenant_id", "claim_id") REFERENCES "claims"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_commands" ADD CONSTRAINT "claim_commands_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_commands" ADD CONSTRAINT "claim_commands_tenant_id_claim_id_fkey" FOREIGN KEY ("tenant_id", "claim_id") REFERENCES "claims"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
