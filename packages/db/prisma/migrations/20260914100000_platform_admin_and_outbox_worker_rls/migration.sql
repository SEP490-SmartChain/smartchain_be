-- ============================================================================
-- Migration: 20260914100000_platform_admin_and_outbox_worker_rls
--
-- 1. Cho phép worker chạy bằng runtime role app_user xử lý outbox_events xuyên tenant
--    khi bật setting transaction-scoped app.is_worker = 'true'.
-- 2. Cho phép Super Admin Console chạy bằng runtime role app_user tìm kiếm user (admin email)
--    xuyên tenant khi bật setting transaction-scoped app.is_platform_admin = 'true'.
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'outbox_events') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'outbox_events'
        AND policyname = 'outbox_worker_access'
    ) THEN
      CREATE POLICY outbox_worker_access ON public.outbox_events
        FOR ALL
        USING (
          current_setting('app.is_worker', true) = 'true'
        )
        WITH CHECK (
          current_setting('app.is_worker', true) = 'true'
        );
    END IF;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'users') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'users'
        AND policyname = 'platform_admin_user_read'
    ) THEN
      CREATE POLICY platform_admin_user_read ON public.users
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        );
    END IF;
  END IF;
END
$$;
