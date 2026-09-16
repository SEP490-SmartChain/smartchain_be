-- Preflight: Fail immediately if case-insensitive duplicate emails exist within any tenant.
-- If this migration fails, duplicates must be resolved manually before re-running.
DO $$
DECLARE
  dup_count INT;
BEGIN
  SELECT COUNT(*) INTO dup_count
  FROM (
    SELECT tenant_id, LOWER(email)
    FROM users
    WHERE deleted_at IS NULL
    GROUP BY tenant_id, LOWER(email)
    HAVING COUNT(*) > 1
  ) dupes;

  IF dup_count > 0 THEN
    RAISE EXCEPTION
      'PREFLIGHT FAILED: % group(s) of case-insensitive duplicate emails detected in tenant scope. '
      'Resolve all duplicates manually before re-running this migration.',
      dup_count;
  END IF;
END $$;

-- Create a functional unique index that is case-insensitive
CREATE UNIQUE INDEX IF NOT EXISTS "users_tenant_id_email_lower_key" ON "users" ("tenant_id", LOWER("email")) WHERE "deleted_at" IS NULL;

-- Drop the overlapping index if it exists (from the old schema)
DROP INDEX IF EXISTS "users_tenant_id_email_key";
