-- Enforce 1 active email = 1 workspace unique constraint to prevent registration race conditions.
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_active_unique" ON "users" (LOWER("email")) WHERE "deleted_at" IS NULL;
