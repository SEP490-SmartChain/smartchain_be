-- ============================================================================
-- Migration: 20260924000000_api_key_prefix_lookup
--
-- Pre-authentication API key discovery for Sales Channel System integrations
-- (ERP/POS/website calling SmartChain with an X-Api-Key header), mirroring the
-- auth_email_lookup and password_reset_token_lookup policies. The tenant is not
-- known until the key is found, so app_user may SELECT tenant_api_keys only by
-- exact key_prefix while the transaction-local app.api_key_prefix setting is
-- active. Revoked, soft-deleted and expired keys are excluded at the policy
-- level so they are invisible to the lookup, not merely rejected afterwards.
-- No pre-auth writes or access to other rows/tables are granted.
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenant_api_keys') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'tenant_api_keys'
        AND policyname = 'api_key_prefix_lookup'
    ) THEN
      CREATE POLICY api_key_prefix_lookup ON public.tenant_api_keys
        FOR SELECT
        USING (
          status = 'ACTIVE'
          AND revoked_at IS NULL
          AND deleted_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())
          AND key_prefix = nullif(current_setting('app.api_key_prefix', true), '')
        );
    END IF;
  END IF;
END
$$;
