-- Additive owner support: existing tenant password-reset/invitation/email-verify tokens remain valid.
ALTER TABLE user_tokens ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE user_tokens ALTER COLUMN tenant_id DROP NOT NULL;
ALTER TABLE user_tokens ADD COLUMN platform_user_id uuid REFERENCES platform_users(id);
ALTER TABLE user_tokens ADD CONSTRAINT user_tokens_owner_check CHECK (
  (user_id IS NOT NULL AND tenant_id IS NOT NULL AND platform_user_id IS NULL)
  OR (user_id IS NULL AND tenant_id IS NULL AND platform_user_id IS NOT NULL)
);
CREATE INDEX user_tokens_platform_user_id_idx ON user_tokens(platform_user_id);

-- Mirrors platform_session_owner on refresh_tokens (20260906000000_auth_sessions). Pre-auth
-- discovery is granted separately by password_reset_token_lookup; this policy is what lets the
-- post-lookup claim/update of a platform-owned row succeed once app.platform_user has been set
-- to the resolved owner.
CREATE POLICY platform_password_reset_owner ON user_tokens USING (
  tenant_id IS NULL AND platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid
) WITH CHECK (
  tenant_id IS NULL AND platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid
);
