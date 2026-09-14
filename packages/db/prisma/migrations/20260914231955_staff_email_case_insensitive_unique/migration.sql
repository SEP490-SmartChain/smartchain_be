-- Create a functional unique index that is case-insensitive
CREATE UNIQUE INDEX IF NOT EXISTS "users_tenant_id_email_lower_key" ON "users" ("tenant_id", LOWER("email"));
