-- CreateEnum
CREATE TYPE "WebhookEndpointStatus" AS ENUM ('UNVERIFIED', 'HEALTHY', 'FAILED');

-- AlterTable
ALTER TABLE "webhook_endpoints"
  ADD COLUMN "status" "WebhookEndpointStatus" NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN "last_ping_at" TIMESTAMPTZ(6),
  ADD COLUMN "last_ping_message" TEXT;

-- CreateIndex
CREATE INDEX "webhook_endpoints_tenant_id_status_idx" ON "webhook_endpoints"("tenant_id", "status");
