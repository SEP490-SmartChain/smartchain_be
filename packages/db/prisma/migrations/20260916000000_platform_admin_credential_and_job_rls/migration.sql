-- ============================================================================
-- Migration: 20260916000000_platform_admin_credential_and_job_rls
--
-- 1. Cho phép Super Admin Console chạy bằng runtime role app_user đọc
--    tenant_carrier_credentials khi bật setting transaction-scoped app.is_platform_admin = 'true'.
-- 2. Cho phép Super Admin Console chạy bằng runtime role app_user đọc
--    job_executions (DLQ count/backlog) khi bật setting transaction-scoped app.is_platform_admin = 'true'.
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenant_carrier_credentials') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'tenant_carrier_credentials'
        AND policyname = 'platform_admin_credential_read'
    ) THEN
      CREATE POLICY platform_admin_credential_read ON public.tenant_carrier_credentials
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        );
    END IF;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'job_executions') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'job_executions'
        AND policyname = 'platform_admin_job_executions_read'
    ) THEN
      CREATE POLICY platform_admin_job_executions_read ON public.job_executions
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        );
    END IF;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'dispatch_attempts') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'dispatch_attempts'
        AND policyname = 'platform_admin_dispatch_attempts_read'
    ) THEN
      CREATE POLICY platform_admin_dispatch_attempts_read ON public.dispatch_attempts
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        );
    END IF;
  END IF;
END
$$;

