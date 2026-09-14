-- AlterTable tenants: add suspension and restoration columns per Report 3 (p. 122)
ALTER TABLE "tenants"
  ADD COLUMN IF NOT EXISTS "suspended_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "suspended_by" TEXT,
  ADD COLUMN IF NOT EXISTS "suspension_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "suspension_internal_note" TEXT,
  ADD COLUMN IF NOT EXISTS "unsuspended_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "unsuspended_by" TEXT,
  ADD COLUMN IF NOT EXISTS "restoration_reason" TEXT;
