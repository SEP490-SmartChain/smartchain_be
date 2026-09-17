-- ============================================================================
-- Migration: 20260916000000_password_reset_token_lookup
--
-- Pre-authentication token discovery for password reset confirmation, mirroring
-- the auth_email_lookup policy added for login in 20260906000000_auth_sessions.
-- Restricts app_user to a narrow SELECT on user_tokens by exact token_hash match
-- while the transaction-local app.reset_token_hash setting is active. Expired or
-- already-used tokens are excluded at the policy level so they are invisible to
-- the pre-auth lookup, not merely rejected after the fact. No pre-auth writes or
-- access to other columns/tables are granted.
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'user_tokens') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'user_tokens'
        AND policyname = 'password_reset_token_lookup'
    ) THEN
      CREATE POLICY password_reset_token_lookup ON public.user_tokens
        FOR SELECT
        USING (
          type = 'PASSWORD_RESET'
          AND used_at IS NULL
          AND expires_at > now()
          AND token_hash = nullif(current_setting('app.reset_token_hash', true), '')
        );
    END IF;
  END IF;
END
$$;
