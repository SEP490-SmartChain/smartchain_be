-- Google OAuth user identity link (additive, non-destructive).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "google_sub" TEXT;

-- A Google identity may only be attached to one live seller user.
CREATE UNIQUE INDEX IF NOT EXISTS "users_google_sub_active_unique"
  ON "users" ("google_sub")
  WHERE "deleted_at" IS NULL AND "google_sub" IS NOT NULL;

-- Pre-auth lookup policy: a request may only see the row whose google_sub is
-- bound to the transaction-local app.login_google_sub setting.
DROP POLICY IF EXISTS auth_google_sub_lookup ON users;
CREATE POLICY auth_google_sub_lookup ON users FOR SELECT USING (
  deleted_at IS NULL
  AND google_sub IS NOT NULL
  AND google_sub = nullif(current_setting('app.login_google_sub', true), '')
);
