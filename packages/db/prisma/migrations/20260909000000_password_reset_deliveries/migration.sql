-- Drop confirm lookup policy created in 20260908010000_reset_token_lookup_policy
DROP POLICY IF EXISTS reset_token_lookup ON user_tokens;

-- CreateEnum
CREATE TYPE "PasswordResetDeliveryStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED', 'SUPPRESSED');

-- CreateIndex
CREATE UNIQUE INDEX "user_tokens_id_tenant_id_key" ON "user_tokens"("id", "tenant_id");

-- CreateTable
CREATE TABLE "password_reset_deliveries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "status" "PasswordResetDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "failures" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "lease_id" UUID,
    "lease_expires_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "password_reset_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "password_reset_deliveries_failures_check" CHECK ("failures" >= 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_deliveries_id_tenant_id_key" ON "password_reset_deliveries"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "password_reset_deliveries_tenant_id_status_idx" ON "password_reset_deliveries"("tenant_id", "status");

-- AddForeignKey
ALTER TABLE "password_reset_deliveries" ADD CONSTRAINT "password_reset_deliveries_id_tenant_id_fkey" FOREIGN KEY ("id", "tenant_id") REFERENCES "user_tokens"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_deliveries" ADD CONSTRAINT "password_reset_deliveries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Enable and Force RLS
ALTER TABLE "password_reset_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "password_reset_deliveries" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "password_reset_deliveries"
  USING (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid);

-- Grant privileges to app_user if role exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "password_reset_deliveries" TO app_user;
  END IF;
END
$$;
