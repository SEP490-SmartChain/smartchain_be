-- ============================================================================
-- Migration: 20260917120000_platform_admin_orders_and_decisions_rls
--
-- 1. Cho phép Super Admin Console chạy bằng runtime role app_user đọc
--    orders khi bật setting transaction-scoped app.is_platform_admin = 'true'.
-- 2. Cho phép Super Admin Console chạy bằng runtime role app_user đọc
--    dispatch_decisions khi bật setting transaction-scoped app.is_platform_admin = 'true'.
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'orders') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'orders'
        AND policyname = 'platform_admin_orders_read'
    ) THEN
      CREATE POLICY platform_admin_orders_read ON public.orders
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
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'dispatch_decisions') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'dispatch_decisions'
        AND policyname = 'platform_admin_dispatch_decisions_read'
    ) THEN
      CREATE POLICY platform_admin_dispatch_decisions_read ON public.dispatch_decisions
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        );
    END IF;
  END IF;
END
$$;
