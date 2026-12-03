-- ============================================================================
-- ORCA — bootstrap Row-Level Security (SS-985)
--
-- Chạy MỘT LẦN bằng role owner, sau khi Prisma migrate xong:
--   psql "$DIRECT_DATABASE_URL" -f scripts/sql/00-rls-bootstrap.sql
--
-- CÁI BẪY LỚN NHẤT: RLS KHÔNG có hiệu lực với superuser và với chủ sở hữu bảng
-- (trừ khi bật FORCE). Nếu ứng dụng kết nối bằng chính role đã tạo bảng, bạn
-- sẽ viết đủ policy, test thấy "chạy ngon", và không hề biết là RLS chưa từng
-- được áp dụng. Vì vậy phải có role riêng cho ứng dụng.
-- ============================================================================

-- 1. Role riêng cho ứng dụng, không phải owner, không có BYPASSRLS
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user LOGIN PASSWORD 'app_password';
  END IF;
END
$$;

-- Cấp trên database đang chạy script (orca, orca_test trong CI, ...).
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO app_user', current_database());
END
$$;
GRANT USAGE ON SCHEMA public TO app_user;
-- Sprint5 privileged restoration functions remain unavailable to PUBLIC.
-- Bootstrap can provision request principals after migrations on a fresh database.
DO $$ DECLARE principal text; BEGIN
 IF to_regprocedure('public.orca_putback_source(uuid,uuid)') IS NULL THEN RETURN; END IF;
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_putback_source(uuid,uuid),public.orca_disposal_intent(uuid) TO %I',principal);
  END IF;
 END LOOP;
END $$;

DO $$ BEGIN
 IF to_regprocedure('public.orca_dispatch_health_directory()') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION orca_dispatch_health_directory() TO app_user;
 END IF;
END $$;

-- SS-1029: bootstrap may provision request roles after migrations on a fresh DB.
-- Rebind these read-only policies to the complete request-role list, never workers.
DO $$ DECLARE roles text; BEGIN
 IF to_regprocedure('public.orca_report_authorized(text)') IS NULL THEN RETURN; END IF;
 SELECT string_agg(format('%I',rolname),',') INTO roles FROM pg_roles WHERE rolname IN ('app_user','orca_app');
 IF roles IS NOT NULL THEN
  DROP POLICY IF EXISTS ss1029_health_delivery_read ON webhook_deliveries;
  DROP POLICY IF EXISTS ss1029_health_job_read ON job_executions;
  EXECUTE format('CREATE POLICY ss1029_health_delivery_read ON webhook_deliveries FOR SELECT TO %s USING (public.orca_report_authorized(''report_health.read'') AND EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.id=event_id AND e.tenant_id=webhook_deliveries.tenant_id))',roles);
  EXECUTE format('CREATE POLICY ss1029_health_job_read ON job_executions FOR SELECT TO %s USING (public.orca_report_authorized(''report_health.read''))',roles);
 END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user;

-- Bảng sinh sau này cũng được cấp quyền tự động
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app_user;

-- 1B. Role riêng cho Worker background jobs, không có superuser, không có BYPASSRLS.
-- Chỉ tạo khi chưa tồn tại (giống app_user): script KHÔNG đặt lại mật khẩu role đã có.
-- Migration 20261005010000 đã tạo sẵn role này ở dạng NOLOGIN; khi đó người vận hành
-- tự đặt mật khẩu bằng `ALTER ROLE orca_worker_app WITH LOGIN PASSWORD '...'`.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_worker_app') THEN
    CREATE ROLE orca_worker_app LOGIN PASSWORD 'change_me_local_only';
  END IF;
END
$$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO orca_worker_app', current_database());
END
$$;
GRANT USAGE ON SCHEMA public TO orca_worker_app;
-- KHÔNG cấp quyền bảng ở đây. Worker chỉ có đúng các GRANT bảng/cột trong migration
-- 20261006000000_orca_worker_least_privilege (outbox_events, user_tokens, ... — xem
-- docs/ORCA-WORKER-PRINCIPAL.md §2). Cấp blanket / default privileges cho worker làm
-- policy allowlist của orca_system_job_allowed vô nghĩa với các bảng không có RLS ORCA
-- (ví dụ platform_users).


-- 2. Bật RLS + policy cho mọi bảng có cột tenant_id
--    FORCE ROW LEVEL SECURITY để chính owner cũng bị chặn — tránh việc chạy
--    migration hay script bảo trì mà vô tình đọc chéo dữ liệu.
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT c.relname AS table_name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND a.attname = 'tenant_id'
      AND NOT a.attisdropped
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE  ROW LEVEL SECURITY', t.table_name);
    -- payout_statements owns its split tenant guard (migration 20261126095000); never restore a catch-all.
    IF t.table_name = 'payout_statements' THEN
      CONTINUE;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t.table_name);
    -- Adjustment history uses its own warehouse-scoped read policy.
    IF t.table_name IN ('asn_policy_adjustments','seller_debt_payments','seller_debt_payment_operations') THEN
      CONTINUE;
    END IF;
    -- ORCA migrations own resource/action/seller/warehouse policies. Re-running
    -- bootstrap must not restore the legacy tenant-only permissive policy.
    IF EXISTS (
      SELECT 1 FROM pg_policy p
      WHERE p.polrelid = format('public.%I', t.table_name)::regclass
        AND p.polname = 'orca_read_guard' AND NOT p.polpermissive
    ) THEN
      CONTINUE;
    END IF;
    EXECUTE format($f$
      CREATE POLICY tenant_isolation ON public.%I
        USING (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
    $f$, t.table_name);

    RAISE NOTICE 'RLS đã bật cho %', t.table_name;
  END LOOP;
END
$$;

-- Restore the migration's scoped grants for application roles created after replay.
DO $$ DECLARE principal text; BEGIN
 IF to_regprocedure('public.orca_create_asn_policy_adjustment(uuid,uuid,uuid,uuid,integer,text,jsonb,jsonb)') IS NOT NULL THEN
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON public.asn_policy_adjustments FROM %I', principal);
    EXECUTE format('GRANT SELECT ON public.asn_policy_adjustments TO %I', principal);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_create_asn_policy_adjustment(uuid,uuid,uuid,uuid,integer,text,jsonb,jsonb), public.orca_verify_asn_adjustment_relabel(uuid,uuid,uuid,text) TO %I', principal);
   END IF;
  END LOOP;
 END IF;
END $$;

-- Cash withdrawal requests use row policies and a private bank reference registry.
DO $$ DECLARE principal text; BEGIN
 IF to_regclass('public.seller_cash_withdrawals') IS NOT NULL THEN
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app','orca_worker_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('REVOKE ALL ON public.seller_payout_accounts,public.seller_cash_withdrawals,public.manual_outgoing_transfer_references FROM %I',principal);
    IF principal IN ('app_user','orca_app') THEN
     EXECUTE format('GRANT SELECT,INSERT,UPDATE ON public.seller_payout_accounts,public.seller_cash_withdrawals TO %I',principal);
     EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_cash_withdrawal_lock_tenant(uuid) TO %I',principal);
    END IF;
   END IF;
  END LOOP;
 END IF;
END $$;

-- Debt payment requests have owner-only reads. Only scoped functions can write.
DO $$ DECLARE principal text; BEGIN
 IF to_regprocedure('public.orca_create_debt_payment(uuid,uuid)') IS NOT NULL THEN
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app','orca_worker_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('REVOKE ALL ON public.seller_debt_payments,public.seller_debt_payment_operations FROM %I',principal);
    IF principal IN ('app_user','orca_app') THEN
     EXECUTE format('GRANT SELECT ON public.seller_debt_payments TO %I',principal);
     EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_debt_payment_owner(uuid),public.orca_create_debt_payment(uuid,uuid),public.orca_debt_payment_current(uuid) TO %I',principal);
     IF to_regprocedure('public.orca_sepay_match_debt(uuid,text)') IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sepay_match_debt(uuid,text),public.orca_sepay_post_receipt(uuid),public.orca_sepay_manual_match(uuid,text),public.orca_sepay_posted_context(uuid) TO %I',principal);
     END IF;
    END IF;
   END IF;
  END LOOP;
 END IF;
END $$;


-- 2A. Một số bảng cấu hình cho phép tenant đọc cả dòng dùng chung (tenant_id IS NULL),
--     nhưng application role chỉ được ghi các dòng thuộc đúng tenant hiện tại.
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'carrier_blackout_zones',
    'carrier_rate_cards',
    'notification_templates'
  ]
  LOOP
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = table_name) THEN
      EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', table_name);
      EXECUTE format('DROP POLICY IF EXISTS tenant_or_global_read ON public.%I', table_name);
      EXECUTE format('DROP POLICY IF EXISTS tenant_owned_insert ON public.%I', table_name);
      EXECUTE format('DROP POLICY IF EXISTS tenant_owned_update ON public.%I', table_name);
      EXECUTE format('DROP POLICY IF EXISTS tenant_owned_delete ON public.%I', table_name);

      IF EXISTS (
        SELECT 1 FROM pg_policy p
        WHERE p.polrelid = format('public.%I', table_name)::regclass
          AND p.polname = 'orca_read_guard' AND NOT p.polpermissive
      ) THEN
        CONTINUE;
      END IF;

      EXECUTE format($policy$
        CREATE POLICY tenant_or_global_read ON public.%I
          FOR SELECT
          USING (
            tenant_id IS NULL
            OR tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid
          )
      $policy$, table_name);
      EXECUTE format($policy$
        CREATE POLICY tenant_owned_insert ON public.%I
          FOR INSERT
          WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
      $policy$, table_name);
      EXECUTE format($policy$
        CREATE POLICY tenant_owned_update ON public.%I
          FOR UPDATE
          USING (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
          WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
      $policy$, table_name);
      EXECUTE format($policy$
        CREATE POLICY tenant_owned_delete ON public.%I
          FOR DELETE
          USING (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
      $policy$, table_name);
    END IF;
  END LOOP;
END
$$;


-- 2B. Background worker outbox processing & Platform Admin Console policies
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'outbox_events') THEN
    EXECUTE 'DROP POLICY IF EXISTS outbox_worker_access ON public.outbox_events';
    IF NOT EXISTS (
      SELECT 1 FROM pg_policy
      WHERE polrelid = 'public.outbox_events'::regclass
        AND polname = 'orca_read_guard' AND NOT polpermissive
    ) THEN
    EXECUTE $policy$
      CREATE POLICY outbox_worker_access ON public.outbox_events
        FOR ALL
        USING (
          current_setting('app.is_worker', true) = 'true'
        )
        WITH CHECK (
          current_setting('app.is_worker', true) = 'true'
        )
    $policy$;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'users') THEN
    EXECUTE 'DROP POLICY IF EXISTS platform_admin_user_read ON public.users';
    EXECUTE $policy$
      CREATE POLICY platform_admin_user_read ON public.users
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        )
    $policy$;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenant_carrier_credentials') THEN
    EXECUTE 'DROP POLICY IF EXISTS platform_admin_credential_read ON public.tenant_carrier_credentials';
    IF NOT EXISTS (
      SELECT 1 FROM pg_policy
      WHERE polrelid = 'public.tenant_carrier_credentials'::regclass
        AND polname = 'orca_read_guard' AND NOT polpermissive
    ) THEN
    EXECUTE $policy$
      CREATE POLICY platform_admin_credential_read ON public.tenant_carrier_credentials
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        )
    $policy$;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'job_executions') THEN
    EXECUTE 'DROP POLICY IF EXISTS platform_admin_job_executions_read ON public.job_executions';
    EXECUTE $policy$
      CREATE POLICY platform_admin_job_executions_read ON public.job_executions
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        )
    $policy$;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'dispatch_attempts') THEN
    EXECUTE 'DROP POLICY IF EXISTS platform_admin_dispatch_attempts_read ON public.dispatch_attempts';
    EXECUTE $policy$
      CREATE POLICY platform_admin_dispatch_attempts_read ON public.dispatch_attempts
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        )
    $policy$;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'orders') THEN
    EXECUTE 'DROP POLICY IF EXISTS platform_admin_orders_read ON public.orders';
    EXECUTE $policy$
      CREATE POLICY platform_admin_orders_read ON public.orders
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        )
    $policy$;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'dispatch_decisions') THEN
    EXECUTE 'DROP POLICY IF EXISTS platform_admin_dispatch_decisions_read ON public.dispatch_decisions';
    EXECUTE $policy$
      CREATE POLICY platform_admin_dispatch_decisions_read ON public.dispatch_decisions
        FOR SELECT
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
        )
    $policy$;
  END IF;
END
$$;


-- 3. Chỉ mục bắt buộc — mọi truy vấn đều bị lọc theo tenant_id, nên chỉ mục
--    phức hợp PHẢI bắt đầu bằng tenant_id, nếu không RLS sẽ ép quét toàn bảng.
--    (Chạy sau khi bảng đã tồn tại; xem SRS Mục 8.4)
-- CREATE INDEX IF NOT EXISTS idx_orders_tenant_status
--   ON orders (tenant_id, order_status, created_at DESC);


-- ============================================================================
-- Cách xác minh RLS thật sự hoạt động — đưa vào integration test:
--
--   BEGIN;
--   SELECT set_config('app.actor_scope', 'TENANT', true),
--          set_config('app.seller_user', '<authenticated-seller-user-uuid>', true),
--          set_config('app.platform_user', '', true),
--          set_config('app.current_tenant', '<authenticated-seller-uuid>', true),
--          set_config('app.orca_action', 'orders.read', true);
--   SELECT count(*) FROM orders;   -- chỉ thấy đơn của seller đã xác thực
--   COMMIT;
--
-- Và quan trọng không kém — test trường hợp KHÔNG set context:
--   SELECT count(*) FROM orders;   -- PHẢI trả về 0, không phải trả về tất cả
--
-- Tham số thứ ba của set_config là `true` = chỉ có hiệu lực trong transaction.
-- Nếu để `false`, giá trị sẽ dính vào connection và rò sang request kế tiếp
-- dùng lại connection đó từ pool. Đây là lỗi bảo mật rất khó phát hiện.
-- PLATFORM dùng app.platform_user và app.warehouse; policy đọc role/assignment
-- còn hiệu lực trong DB. warehouse_ids/JWT/client filters không cấp quyền.
-- PLATFORM_ALL không phải actor scope. Admin/Accountant vẫn qua action policy.
-- ============================================================================

-- UC-164 demand forecast run predicates; PUBLIC EXECUTE is revoked in their migration.
DO $$ DECLARE principal text; BEGIN
 IF to_regprocedure('public.orca_forecast_run_owner(uuid)') IS NOT NULL THEN
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_forecast_run_owner(uuid),public.orca_forecast_run_worker(uuid,uuid) TO %I',principal);
   END IF;
  END LOOP;
 END IF;
END $$;

-- Only the own-seller aggregate read model; PUBLIC EXECUTE is revoked in its migration.
DO $$ BEGIN
 IF to_regprocedure('public.orca_closeout_snapshot(uuid)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_closeout_snapshot(uuid) TO app_user;
 END IF;
 IF to_regprocedure('public.orca_product_outstanding(uuid)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_product_outstanding(uuid) TO app_user;
 END IF;
END $$;

-- CI provisions its restricted application role after migrations. Keep PUBLIC revoked.
DO $$ DECLARE helper text; BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
  FOREACH helper IN ARRAY ARRAY['public.orca_closeout_snapshot(uuid)','public.orca_product_outstanding(uuid)','public.orca_stock_storage_eligible(uuid)','public.orca_warehouse_outstanding(uuid)','public.orca_manager_assignment(uuid)','public.orca_warehouse_calendar(uuid,timestamp with time zone)','public.orca_asn_intake_available(uuid,timestamp with time zone)','public.orca_inventory_warning_days(uuid,uuid,integer)'] LOOP
   IF to_regprocedure(helper) IS NOT NULL THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO orca_app',to_regprocedure(helper));
   END IF;
  END LOOP;
 END IF;
END $$;

-- D11 settings helpers must also be available when CI provisions the API role after migrations.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_app')
   AND to_regprocedure('public.orca_seller_dispatch_policy()') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_seller_dispatch_policy(),
    public.orca_save_seller_dispatch_policy(integer, boolean), public.orca_freight_markup(),
    public.orca_save_freight_markup(integer, text),
    public.orca_pick_parent_ready(uuid),
    public.orca_store_dispatch_offer(uuid, uuid, integer, text, text, integer, jsonb, timestamptz),
    public.orca_confirm_dispatch_offers(text, jsonb),
    public.orca_seller_parcel_sku_estimates(uuid[]) TO orca_app;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_app')
   AND to_regprocedure('public.orca_seller_dispatch_review(uuid)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_seller_dispatch_review(uuid),
    public.orca_confirm_packed_dispatch_review(uuid, uuid, uuid),
    public.orca_dispatch_review_states(uuid[]) TO orca_app;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_app')
   AND to_regprocedure('public.orca_seller_parcel_freight_reviews(uuid[])') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_seller_order_freight_projection(uuid[]),
    public.orca_seller_parcel_freight_reviews(uuid[]) TO orca_app;
 END IF;
END $$;

-- Scoped warehouse aggregates and boolean eligibility/assignment helpers; PUBLIC EXECUTE is revoked.
DO $$ DECLARE principal text; BEGIN
 IF to_regprocedure('public.orca_asn_warehouse_storage_capacity(uuid)') IS NOT NULL THEN
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_asn_warehouse_storage_capacity(uuid) TO %I',principal);
   END IF;
  END LOOP;
 END IF;
END $$;

-- Application principals may be provisioned after migrations (including orca_app in CI).
DO $$ DECLARE principal text; BEGIN
 IF to_regprocedure('public.orca_asn_warehouse_quota(uuid)') IS NOT NULL THEN
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_asn_warehouse_quota(uuid) TO %I',principal);
   END IF;
  END LOOP;
 END IF;
END $$;

-- Keep this allowlist aligned with 20261022120000_allocation_application_grants;
-- granting EXECUTE does not replace the helpers' seller/warehouse/action checks.
DO $$ DECLARE principal text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_inventory_order_lot(uuid,uuid,uuid),public.orca_order_allocation(uuid),public.orca_order_backorder_reminder(uuid),public.orca_pick_billing_intent(uuid),public.orca_pick_wave_request_create(uuid,uuid,uuid,uuid,timestamptz,text),public.orca_pick_wave_request_status(uuid) TO %I',principal);
  END IF;
 END LOOP;
END $$;

-- Cycle-count helpers are granted during migration only to existing request roles.
-- Restore the same narrow grants when bootstrap provisions a role after replay.
DO $$ DECLARE principal text; helper text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   FOREACH helper IN ARRAY ARRAY[
    'public.orca_count_warehouse_staff(uuid)',
    'public.orca_count_movement_valid(uuid,uuid,uuid,uuid,text,text,integer,integer)'
   ] LOOP
    IF to_regprocedure(helper) IS NOT NULL THEN
     EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',to_regprocedure(helper),principal);
    END IF;
   END LOOP;
  END IF;
 END LOOP;
END $$;

DO $$ DECLARE principal text; BEGIN
 IF to_regprocedure('public.orca_warehouse_outbox_evidence_allowed(text,text,uuid,uuid,jsonb,text)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_warehouse_outbox_evidence_allowed(text,text,uuid,uuid,jsonb,text) TO app_user;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
   GRANT EXECUTE ON FUNCTION public.orca_warehouse_outbox_evidence_allowed(text,text,uuid,uuid,jsonb,text) TO orca_app;
  END IF;
 END IF;
 IF to_regprocedure('public.orca_stock_storage_eligible(uuid)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_stock_storage_eligible(uuid) TO app_user;
 END IF;
 IF to_regprocedure('public.orca_warehouse_outstanding(uuid)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_warehouse_outstanding(uuid) TO app_user;
 END IF;
 IF to_regprocedure('public.orca_manager_assignment(uuid)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_manager_assignment(uuid) TO app_user;
 END IF;
 IF to_regprocedure('public.orca_warehouse_calendar(uuid,timestamp with time zone)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_warehouse_calendar(uuid,timestamptz) TO app_user;
 END IF;
 IF to_regprocedure('public.orca_asn_intake_available(uuid,timestamp with time zone)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_asn_intake_available(uuid,timestamptz) TO app_user;
 END IF;
 IF to_regprocedure('public.orca_report_authorized(text)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_report_authorized(text) TO app_user;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
   GRANT EXECUTE ON FUNCTION public.orca_report_authorized(text) TO orca_app;
  END IF;
 END IF;
 IF to_regprocedure('public.orca_recon_link_remittance(uuid,text,numeric,timestamp with time zone,text)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_recon_link_remittance(uuid,text,numeric,timestamptz,text),
   public.orca_recon_link_sepay(uuid,uuid),public.orca_recon_remittances(uuid),public.orca_recon_cod_aging(integer,integer,text),
   public.orca_recon_update_dispute(uuid,integer,text,text,numeric,text,jsonb) TO app_user;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
   GRANT EXECUTE ON FUNCTION public.orca_recon_link_remittance(uuid,text,numeric,timestamptz,text),
    public.orca_recon_link_sepay(uuid,uuid),public.orca_recon_remittances(uuid),public.orca_recon_cod_aging(integer,integer,text),
    public.orca_recon_update_dispute(uuid,integer,text,text,numeric,text),public.orca_recon_update_dispute(uuid,integer,text,text,numeric,text,jsonb) TO orca_app;
  END IF;
 END IF;
 IF to_regprocedure('public.orca_inventory_warning_days(uuid,uuid,integer)') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION public.orca_inventory_warning_days(uuid,uuid,integer) TO app_user;
 END IF;
 -- The restricted application role in CI is provisioned after the directory migration.
 IF to_regprocedure('public.orca_asn_receipt_notice_candidates(timestamptz,uuid,timestamptz,uuid)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_asn_receipt_notice_candidates(timestamptz,uuid,timestamptz,uuid) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_asn_receipt_notice_candidates(timestamptz,uuid,timestamptz,uuid) TO %I', principal);
   END IF;
  END LOOP;
 END IF;
 IF to_regprocedure('public.orca_asn_warehouse_scope()') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_asn_warehouse_scope() FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_asn_warehouse_scope() TO %I', principal);
   END IF;
  END LOOP;
 END IF;
 IF to_regprocedure('public.orca_asn_warehouse_storage_capacity(uuid)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_asn_warehouse_storage_capacity(uuid) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_asn_warehouse_storage_capacity(uuid) TO %I', principal);
   END IF;
  END LOOP;
 END IF;
 IF to_regprocedure('public.orca_asn_warehouse_quota(uuid)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_asn_warehouse_quota(uuid) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_asn_warehouse_quota(uuid) TO %I', principal);
   END IF;
  END LOOP;
 END IF;
 IF to_regprocedure('public.orca_plan_change_worker_warehouse_check(uuid[])') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_plan_change_worker_warehouse_check(uuid[]) FROM PUBLIC;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_worker_app') THEN
   GRANT EXECUTE ON FUNCTION public.orca_plan_change_worker_warehouse_check(uuid[]) TO orca_worker_app;
  END IF;
 END IF;
END $$;

-- UC-166 (Report 3 UC-156): revoke direct access (including future blanket/default grants)
-- and restore narrow EXECUTE privileges for roles provisioned after migrations.
DO $$ DECLARE principal text; tbl text; BEGIN
 FOREACH tbl IN ARRAY ARRAY[
  'public.fulfillment_sla_risk_runs',
  'public.fulfillment_sla_risk_observations',
  'public.fulfillment_sla_risk_export_warehouses'
 ] LOOP
  IF to_regclass(tbl) IS NOT NULL THEN
   EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC', tbl);
   FOREACH principal IN ARRAY ARRAY['app_user','orca_app','orca_worker_app','orca_sla_risk_exporter'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
     EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', tbl, principal);
    END IF;
   END LOOP;
  END IF;
 END LOOP;

 IF to_regprocedure('public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb) TO %I', principal);
   END IF;
  END LOOP;
 ELSIF to_regprocedure('public.orca_sla_risk_read_latest(uuid,integer,integer,text)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_sla_risk_read_latest(uuid,integer,integer,text) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sla_risk_read_latest(uuid,integer,integer,text) TO %I', principal);
   END IF;
  END LOOP;
 END IF;

 IF to_regprocedure('public.orca_sla_risk_read_picking_targets(uuid,uuid)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_sla_risk_read_picking_targets(uuid,uuid) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sla_risk_read_picking_targets(uuid,uuid) TO %I', principal);
   END IF;
  END LOOP;
 END IF;

 IF to_regprocedure('public.orca_sla_risk_discover_warehouses(uuid,integer,uuid[],boolean)') IS NOT NULL
    AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_worker_app') THEN
  REVOKE ALL ON FUNCTION
    public.orca_sla_risk_discover_warehouses(uuid,integer,uuid[],boolean),
    public.orca_sla_risk_reclaim_expired_run(uuid,integer,integer),
    public.orca_sla_risk_read_unscored_batch(uuid,uuid,uuid,integer,integer),
    public.orca_sla_risk_write_scores(uuid,uuid,uuid,integer,jsonb),
    public.orca_sla_risk_finalize_run(uuid,uuid,uuid,integer,text),
    public.orca_sla_risk_purge_expired(integer,integer)
  FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION
    public.orca_sla_risk_discover_warehouses(uuid,integer,uuid[],boolean),
    public.orca_sla_risk_reclaim_expired_run(uuid,integer,integer),
    public.orca_sla_risk_read_unscored_batch(uuid,uuid,uuid,integer,integer),
    public.orca_sla_risk_write_scores(uuid,uuid,uuid,integer,jsonb),
    public.orca_sla_risk_finalize_run(uuid,uuid,uuid,integer,text),
    public.orca_sla_risk_purge_expired(integer,integer)
  TO orca_worker_app;
  IF to_regprocedure('public.orca_sla_risk_capture_and_claim(uuid,timestamptz,text,integer,integer,text,text,text,boolean,text)') IS NOT NULL THEN
   REVOKE ALL ON FUNCTION public.orca_sla_risk_capture_and_claim(uuid,timestamptz,text,integer,integer,text,text,text,boolean,text) FROM PUBLIC;
   GRANT EXECUTE ON FUNCTION public.orca_sla_risk_capture_and_claim(uuid,timestamptz,text,integer,integer,text,text,text,boolean,text) TO orca_worker_app;
  ELSIF to_regprocedure('public.orca_sla_risk_capture_and_claim(uuid,timestamptz,text,integer,integer,text,text,text)') IS NOT NULL THEN
   REVOKE ALL ON FUNCTION public.orca_sla_risk_capture_and_claim(uuid,timestamptz,text,integer,integer,text,text,text) FROM PUBLIC;
   GRANT EXECUTE ON FUNCTION public.orca_sla_risk_capture_and_claim(uuid,timestamptz,text,integer,integer,text,text,text) TO orca_worker_app;
  END IF;
  IF to_regprocedure('public.orca_sla_risk_reset_epoch(uuid,uuid,uuid,text,text,text,integer,boolean,text)') IS NOT NULL THEN
   REVOKE ALL ON FUNCTION public.orca_sla_risk_reset_epoch(uuid,uuid,uuid,text,text,text,integer,boolean,text) FROM PUBLIC;
   GRANT EXECUTE ON FUNCTION public.orca_sla_risk_reset_epoch(uuid,uuid,uuid,text,text,text,integer,boolean,text) TO orca_worker_app;
  ELSIF to_regprocedure('public.orca_sla_risk_reset_epoch(uuid,uuid,uuid,text,text,text,integer)') IS NOT NULL THEN
   REVOKE ALL ON FUNCTION public.orca_sla_risk_reset_epoch(uuid,uuid,uuid,text,text,text,integer) FROM PUBLIC;
   GRANT EXECUTE ON FUNCTION public.orca_sla_risk_reset_epoch(uuid,uuid,uuid,text,text,text,integer) TO orca_worker_app;
  END IF;
 END IF;

 IF to_regprocedure('public.orca_sla_risk_export(uuid,timestamptz,timestamptz,timestamptz,integer,text)') IS NOT NULL
    AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_sla_risk_exporter') THEN
  REVOKE ALL ON FUNCTION public.orca_sla_risk_export(uuid,timestamptz,timestamptz,timestamptz,integer,text) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.orca_sla_risk_export(uuid,timestamptz,timestamptz,timestamptz,integer,text) TO orca_sla_risk_exporter;
 END IF;

 IF to_regprocedure('public.orca_sla_risk_export_manifest(uuid,timestamptz,timestamptz,timestamptz,integer,text)') IS NOT NULL
    AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_sla_risk_exporter') THEN
  REVOKE ALL ON FUNCTION public.orca_sla_risk_export_manifest(uuid,timestamptz,timestamptz,timestamptz,integer,text) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.orca_sla_risk_export_manifest(uuid,timestamptz,timestamptz,timestamptz,integer,text) TO orca_sla_risk_exporter;
 END IF;

 IF to_regprocedure('public.orca_sla_exceptions(boolean,integer,timestamptz,uuid,text)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_sla_exceptions(boolean,integer,timestamptz,uuid,text) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sla_exceptions(boolean,integer,timestamptz,uuid,text) TO %I', principal);
   END IF;
  END LOOP;
 END IF;

 IF to_regprocedure('public.orca_operational_bin_space(uuid,uuid)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_operational_bin_space(uuid,uuid) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app','orca_worker_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_operational_bin_space(uuid,uuid) TO %I', principal);
   END IF;
  END LOOP;
 END IF;

 IF to_regprocedure('public.orca_sla_exceptions(boolean,integer,timestamptz,uuid,text,uuid)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_sla_exceptions(boolean,integer,timestamptz,uuid,text,uuid) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sla_exceptions(boolean,integer,timestamptz,uuid,text,uuid) TO %I', principal);
   END IF;
  END LOOP;
 END IF;

 IF to_regprocedure('public.orca_sla_exceptions(boolean,integer,timestamptz,uuid,text,uuid,uuid)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_sla_exceptions(boolean,integer,timestamptz,uuid,text,uuid,uuid) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sla_exceptions(boolean,integer,timestamptz,uuid,text,uuid,uuid) TO %I', principal);
   END IF;
  END LOOP;
 END IF;

 IF to_regprocedure('public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb) TO %I', principal);
   END IF;
  END LOOP;
 END IF;

 IF to_regprocedure('public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb,uuid)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb,uuid) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb,uuid) TO %I', principal);
   END IF;
  END LOOP;
 END IF;

 IF to_regprocedure('public.orca_exception_worklist(text,text,uuid,text,text,text,uuid,integer,text,integer,timestamptz,timestamptz,timestamptz,uuid)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_exception_worklist(text,text,uuid,text,text,text,uuid,integer,text,integer,timestamptz,timestamptz,timestamptz,uuid) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_exception_worklist(text,text,uuid,text,text,text,uuid,integer,text,integer,timestamptz,timestamptz,timestamptz,uuid) TO %I', principal);
   END IF;
  END LOOP;
 END IF;

 IF to_regprocedure('public.orca_pick_native_barcode_allowed(uuid,text)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_pick_native_barcode_allowed(uuid,text) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_pick_native_barcode_allowed(uuid,text) TO %I', principal);
   END IF;
  END LOOP;
 END IF;

 IF to_regprocedure('public.orca_pick_native_barcode_allowed(uuid,text,text)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.orca_pick_native_barcode_allowed(uuid,text,text) FROM PUBLIC;
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_pick_native_barcode_allowed(uuid,text,text) TO %I', principal);
   END IF;
  END LOOP;
 END IF;
END $$;
