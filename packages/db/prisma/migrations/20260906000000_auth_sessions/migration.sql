-- Additive owner support: existing tenant refresh sessions remain valid.
ALTER TABLE refresh_tokens ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE refresh_tokens ALTER COLUMN tenant_id DROP NOT NULL;
ALTER TABLE refresh_tokens ADD COLUMN platform_user_id uuid REFERENCES platform_users(id);
ALTER TABLE refresh_tokens ADD COLUMN remember_session boolean NOT NULL DEFAULT false;
ALTER TABLE refresh_tokens ADD CONSTRAINT refresh_tokens_owner_check CHECK (
  (user_id IS NOT NULL AND tenant_id IS NOT NULL AND platform_user_id IS NULL)
  OR (user_id IS NULL AND tenant_id IS NULL AND platform_user_id IS NOT NULL)
);
CREATE INDEX refresh_tokens_platform_user_id_idx ON refresh_tokens(platform_user_id);
CREATE INDEX users_login_email_idx ON users(lower(email)) WHERE deleted_at IS NULL;
CREATE INDEX platform_users_login_email_idx ON platform_users(lower(email)) WHERE deleted_at IS NULL;

-- Narrow login discovery. No pre-auth writes or other tenant tables are granted.
CREATE POLICY auth_email_lookup ON users FOR SELECT USING (
  deleted_at IS NULL AND lower(email) = nullif(current_setting('app.login_email', true), '')
);
-- Platform sessions are not tenant sessions; restrict them to their verified owner.
CREATE POLICY platform_session_owner ON refresh_tokens USING (
  tenant_id IS NULL AND platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid
) WITH CHECK (
  tenant_id IS NULL AND platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid
);

-- Pools may reuse a connection whose transaction-local custom setting reset to ''.
-- Update existing installations without requiring another bootstrap invocation.
DO $$
DECLARE auth_table text;
BEGIN
  FOREACH auth_table IN ARRAY ARRAY['users', 'refresh_tokens'] LOOP
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = auth_table AND policyname = 'tenant_isolation') THEN
      EXECUTE format($policy$
        ALTER POLICY tenant_isolation ON public.%I
          USING (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
          WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
      $policy$, auth_table);
    END IF;
  END LOOP;
END
$$;
