-- Google OAuth PostgreSQL RLS support:
--   1. Allow Google OAuth tenant/onboarding transactions to insert their 3
--      canonical `user.*` outbox events under `outbox_events` INSERT policies
--      (preserving all existing permissive and restrictive ORCA policies).
--   2. Allow pre-auth tax ID uniqueness lookup during Google business
--      onboarding without weakening `tenant_settings` isolation.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.orca_google_oauth_outbox_allowed(
  event_type text,
  aggregate_type text,
  aggregate uuid,
  seller uuid,
  warehouse uuid,
  owner_scope text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  SELECT nullif(current_setting('app.platform_user', true), '') IS NULL
    AND seller IS NOT NULL
    AND seller = nullif(current_setting('app.current_tenant', true), '')::uuid
    AND warehouse IS NULL
    AND owner_scope = 'TENANT'
    AND aggregate_type = 'user'
    AND (
      (
        event_type IN ('user.google_linked', 'user.invitation_accepted_via_google')
        AND current_setting('app.actor_scope', true) = 'TENANT'
        AND current_setting('app.orca_action', true) = 'auth.google_oauth.update'
        AND aggregate = nullif(current_setting('app.seller_user', true), '')::uuid
        AND EXISTS (
          SELECT 1
          FROM public.users u
          JOIN public.tenants t ON t.id = u.tenant_id
          WHERE u.id = aggregate
            AND u.tenant_id = seller
            AND u.deleted_at IS NULL
            AND u.status = 'ACTIVE'
            AND u.google_sub IS NOT NULL
            AND t.deleted_at IS NULL
            AND t.status = 'ACTIVE'
        )
      )
      OR (
        event_type = 'user.google_business_registered'
        AND current_setting('app.orca_action', true) = 'auth.google_oauth.onboarding'
        AND nullif(current_setting('app.seller_user', true), '') IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.users u
          JOIN public.tenants t ON t.id = u.tenant_id
          WHERE u.id = aggregate
            AND u.tenant_id = seller
            AND u.deleted_at IS NULL
            AND u.status = 'ACTIVE'
            AND u.google_sub IS NOT NULL
            AND lower(u.email) = nullif(current_setting('app.login_email', true), '')
            AND t.deleted_at IS NULL
            AND t.status = 'ACTIVE'
        )
      )
    )
$$;

REVOKE ALL ON FUNCTION public.orca_google_oauth_outbox_allowed(text, text, uuid, uuid, uuid, text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION public.orca_google_oauth_outbox_allowed(text, text, uuid, uuid, uuid, text) TO app_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_app') THEN
    GRANT EXECUTE ON FUNCTION public.orca_google_oauth_outbox_allowed(text, text, uuid, uuid, uuid, text) TO orca_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_worker_app') THEN
    GRANT EXECUTE ON FUNCTION public.orca_google_oauth_outbox_allowed(text, text, uuid, uuid, uuid, text) TO orca_worker_app;
  END IF;
END $$;

DO $$ DECLARE p record; BEGIN
  FOR p IN
    SELECT polname, pg_get_expr(polwithcheck, polrelid) AS checked
    FROM pg_policy
    WHERE polrelid = 'public.outbox_events'::regclass AND polcmd = 'a'
  LOOP
    IF p.checked IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format(
      'ALTER POLICY %I ON public.outbox_events WITH CHECK ((%s) OR public.orca_google_oauth_outbox_allowed(type,aggregate_type,aggregate_id,tenant_id,warehouse_id,owner_scope::text))',
      p.polname,
      p.checked
    );
  END LOOP;
END $$;

DROP POLICY IF EXISTS google_onboarding_tax_id_lookup ON public.tenant_settings;
CREATE POLICY google_onboarding_tax_id_lookup ON public.tenant_settings
  FOR SELECT USING (
    deleted_at IS NULL
    AND key = 'COMPANY_TAX_ID'
    AND value = nullif(current_setting('app.login_tax_id', true), '')
    AND EXISTS (
      SELECT 1 FROM public.tenants t
      WHERE t.id = tenant_settings.tenant_id
        AND t.deleted_at IS NULL
        AND t.status = 'ACTIVE'
    )
  );

COMMIT;
