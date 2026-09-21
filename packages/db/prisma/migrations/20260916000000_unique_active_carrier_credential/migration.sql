-- Enforce 1 active carrier configuration per environment per tenant unique constraint to prevent race conditions.
CREATE UNIQUE INDEX IF NOT EXISTS "tenant_carrier_active_env_unique"
ON "tenant_carrier_credentials" ("tenant_id", "carrier_id", "environment")
WHERE "deleted_at" IS NULL;
