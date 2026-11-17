-- Optimistic-lock revision used by Google account linking (additive).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;
