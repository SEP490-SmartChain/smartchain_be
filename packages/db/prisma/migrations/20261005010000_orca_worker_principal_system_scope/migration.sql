-- Migration: 20261005010000_orca_worker_principal_system_scope
-- Scope: Add orca_worker_app role, orca_system_job_allowed function, and SYSTEM scope support in orca_resource_allowed.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Create orca_worker_app role (if not exists, NOLOGIN without password)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_worker_app') THEN
    CREATE ROLE orca_worker_app NOLOGIN;
  END IF;
END
$$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO orca_worker_app', current_database());
END
$$;
GRANT USAGE ON SCHEMA public TO orca_worker_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO orca_worker_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO orca_worker_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO orca_worker_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO orca_worker_app;

-- 2. Create orca_system_job_allowed function
CREATE OR REPLACE FUNCTION orca_system_job_allowed(job text, resource text, operation text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE job
    -- Job 1: Quét và cập nhật audit log từ outbox IAM
    WHEN 'iam_outbox_audit' THEN
      resource = 'outbox' AND operation IN ('read', 'update')
    ELSE false
  END;
$$;

-- 3. Update orca_resource_allowed to support SYSTEM scope
CREATE OR REPLACE FUNCTION orca_resource_allowed(resource text, seller uuid, warehouse uuid, operation text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE is_read boolean := operation='read'; seller_match boolean; action text;
  actor_scope text; related_read boolean; related_write boolean;
  p_admin boolean; p_ops boolean; p_manager boolean; p_staff boolean; p_accountant boolean;
  s_owner boolean; s_staff boolean; w_allowed boolean;
BEGIN
  action=current_setting('app.orca_action',true);
  actor_scope=current_setting('app.actor_scope',true);
  IF actor_scope='TENANT' THEN
    IF nullif(current_setting('app.seller_user',true),'') IS NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN RETURN false; END IF;
  ELSIF actor_scope='PLATFORM' THEN
    IF nullif(current_setting('app.platform_user',true),'') IS NULL OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL THEN RETURN false; END IF;
  ELSIF actor_scope='SYSTEM' THEN
    -- RÀNG BUỘC SỐNG CÒN 1: Chỉ chấp nhận khi kết nối từ database role orca_worker_app
    IF current_user <> 'orca_worker_app' THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Cannot write under SYSTEM scope as %', current_user USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    -- RÀNG BUỘC SỐNG CÒN 2: Bắt buộc cả seller_user và platform_user đều phải rỗng
    IF nullif(current_setting('app.seller_user',true),'') IS NOT NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Cannot write under SYSTEM scope with dirty user context' USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    -- RÀNG BUỘC 3: Action phải tương thích với resource và operation (cho phép read khi đang update)
    IF NOT coalesce(action = resource || '.' || operation OR (is_read AND action = resource || '.update'), false) THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Action % does not match %.%', action, resource, operation USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    -- RÀNG BUỘC 4: Kiểm tra job allowlist
    IF NOT public.orca_system_job_allowed(
      current_setting('app.system_job', true),
      resource,
      operation
    ) THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Job % is not allowed to % %', current_setting('app.system_job', true), operation, resource USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    RETURN true;
  ELSE RETURN false;
  END IF;
  -- A physical transaction touches parent metadata and occupancy as well as stock.
  -- These explicit dependencies still go through each resource's role/warehouse check.
  related_read=is_read AND resource IN ('warehouse','bin_occupancy','inventory','lot','execution','execution_internal','count_internal','asn','returns','disposition')
    AND split_part(action,'.',1) IN ('inventory','lot','execution','execution_internal','count_internal','asn','returns','disposition','shipment');
  related_write=resource IN ('inventory','bin_occupancy') AND operation<>'read'
    AND split_part(action,'.',1) IN ('inventory','execution','execution_internal','returns','disposition')
    AND split_part(action,'.',2) IN ('create','update','delete');
  related_write=related_write OR (resource='warehouse' AND operation='update'
    AND split_part(action,'.',1) IN ('inventory','execution','execution_internal','returns','disposition')
    AND split_part(action,'.',2) IN ('create','update','delete'));
  related_write=related_write OR (resource='execution' AND operation='update'
    AND split_part(action,'.',1)='shipment' AND split_part(action,'.',2) IN ('create','update'));
  related_write=related_write OR (resource IN ('finance','tariff','execution') AND operation='update'
    AND action=resource||'.create'); -- Parent locks during line/allocation creation.
  related_write=related_write OR (resource='outbox' AND operation='create'
    AND split_part(action,'.',1) IN ('inventory','lot','execution','execution_internal','asn','orders','shipment',
      'returns','disposition','claim','contract','finance','statement_review','payout_review','tariff','rule','exception',
      'staff','api_key','workspace','seller_status')
    AND split_part(action,'.',2) IN ('create','update','delete'));
  IF NOT coalesce(action=resource||'.'||operation OR related_read OR related_write
    OR (is_read AND action=ANY(ARRAY[resource||'.create',resource||'.update',resource||'.delete'])),false) THEN RETURN false; END IF;
  seller_match=seller IS NOT NULL AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid;
  s_owner=public.orca_has_seller_role(ARRAY['SELLER_OWNER']);
  s_staff=public.orca_has_seller_role(ARRAY['SELLER_STAFF']);
  p_admin=public.orca_has_platform_role(ARRAY['ORCA_ADMIN']);
  p_ops=public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']);
  p_manager=public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']);
  p_staff=public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']);
  p_accountant=public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']);
  w_allowed=public.orca_warehouse_allowed(warehouse);
  CASE resource
    WHEN 'staff' THEN RETURN (seller_match AND s_owner) OR p_admin;
    WHEN 'api_key' THEN RETURN seller_match AND s_owner;
    WHEN 'workspace' THEN RETURN seller_match AND s_owner;
    WHEN 'seller_status' THEN RETURN p_admin;
    WHEN 'warehouse' THEN RETURN (is_read AND ((s_owner OR s_staff) OR (w_allowed AND (p_admin OR p_ops OR p_manager OR p_staff))))
      OR (NOT is_read AND (p_admin OR (related_write AND w_allowed AND (p_manager OR p_staff))));
    WHEN 'bin_occupancy' THEN RETURN w_allowed AND (p_admin AND is_read OR p_ops AND is_read OR p_manager OR p_staff);
    WHEN 'inventory' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR (w_allowed AND ((is_read AND (p_admin OR p_ops OR p_accountant)) OR p_manager OR p_staff));
    WHEN 'lot' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR
      (public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid)
        AND ((is_read AND (p_admin OR p_ops OR p_manager OR p_staff)) OR p_ops OR p_manager OR (operation='create' AND p_staff)));
    WHEN 'asn' THEN RETURN (seller_match AND (s_owner OR s_staff)) OR (is_read AND w_allowed AND (p_admin OR p_ops OR p_manager OR p_staff));
    WHEN 'execution' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR (related_write AND p_ops) OR p_manager OR p_staff));
    WHEN 'execution_internal' THEN RETURN w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff);
    WHEN 'count_internal' THEN RETURN w_allowed AND (p_manager OR p_staff OR (is_read AND p_admin));
    WHEN 'returns' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff));
    WHEN 'disposition' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff));
    WHEN 'claim' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR p_accountant OR (w_allowed AND p_ops) OR (is_read AND p_admin);
    WHEN 'contract' THEN RETURN (seller_match AND s_owner AND (is_read OR operation IN ('create','update'))) OR p_admin OR p_accountant OR (is_read AND p_ops);
    WHEN 'finance' THEN RETURN (is_read AND seller_match AND s_owner) OR p_accountant OR (is_read AND p_admin);
    WHEN 'payout_review' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR p_accountant OR (is_read AND p_admin);
    WHEN 'statement_review' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='update')) OR p_accountant OR (is_read AND p_admin);
    WHEN 'tariff' THEN RETURN p_admin OR p_accountant OR (is_read AND s_owner);
    WHEN 'carrier' THEN RETURN p_admin OR (is_read AND p_accountant);
    WHEN 'carrier_purchase' THEN RETURN p_admin OR p_accountant;
    WHEN 'rule' THEN RETURN p_admin OR (p_ops AND (warehouse IS NULL OR w_allowed));
    WHEN 'orders' THEN RETURN (seller_match AND s_owner) OR (is_read AND seller_match AND s_staff) OR (is_read AND (p_admin OR p_accountant)) OR
      (warehouse IS NOT NULL AND w_allowed AND ((is_read AND (p_admin OR p_accountant OR p_staff)) OR p_ops OR p_manager));
    WHEN 'shipment' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR
      (w_allowed AND (p_ops OR (is_read AND (p_admin OR p_manager OR p_staff OR p_accountant))));
    WHEN 'reconciliation' THEN RETURN p_accountant OR (is_read AND p_admin);
    WHEN 'outbox' THEN
      IF related_write THEN RETURN public.orca_resource_allowed(split_part(action,'.',1),seller,warehouse,split_part(action,'.',2)); END IF;
      RETURN is_read AND p_admin;
    WHEN 'exception' THEN RETURN w_allowed AND (p_ops OR p_manager OR (is_read AND p_admin));
    WHEN 'ai' THEN RETURN (seller_match AND s_owner) OR p_admin OR p_accountant OR (w_allowed AND (p_ops OR p_manager));
    ELSE RETURN false;
  END CASE;
END $$;

COMMIT;
