-- Expand the tenant user profile without locking existing rows into a backfill.
ALTER TABLE "users"
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "avatar_url" TEXT;

ALTER TABLE "users"
  ADD CONSTRAINT "users_phone_format_check"
  CHECK ("phone" IS NULL OR "phone" ~ '^0[0-9]{9}$');
