-- Create a functional unique index that is case-insensitive
CREATE UNIQUE INDEX IF NOT EXISTS "users_tenant_id_email_lower_key" ON "users" ("tenant_id", LOWER("email")) WHERE "deleted_at" IS NULL;

-- Drop the overlapping index if it exists (from the old schema)
DROP INDEX IF EXISTS "users_tenant_id_email_key";
