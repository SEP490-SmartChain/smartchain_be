BEGIN;
SET LOCAL lock_timeout='5s';
CREATE INDEX orders_report_period_idx ON orders(tenant_id,created_at);
CREATE INDEX billable_report_period_idx ON billable_events(event_at,tenant_id);
CREATE INDEX fulfillment_report_period_idx ON fulfillment_orders(warehouse_id,created_at);
CREATE INDEX stock_report_warehouse_idx ON inventory_stocks(warehouse_id);
CREATE INDEX movement_report_period_idx ON inventory_transactions(warehouse_id,created_at);
CREATE INDEX dispatch_report_period_idx ON dispatch_attempts(created_at);
CREATE INDEX job_report_period_idx ON job_executions(started_at);
CREATE INDEX outbox_report_failures_idx ON outbox_events(created_at DESC,id DESC) WHERE status='FAILED' OR (status='PENDING' AND attempts>0);
CREATE INDEX webhook_report_failures_idx ON webhook_deliveries(created_at DESC,id DESC) WHERE status IN ('FAILED','EXHAUSTED') OR (status='PENDING' AND attempts>0);

-- Narrow read actions use the same live identity and assignment checks as core RLS.
-- No SECURITY DEFINER, privilege escalation, operational write or ledger grant.
CREATE FUNCTION orca_report_authorized(action text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE seller boolean; owner boolean; admin boolean; manager boolean; ops boolean; accountant boolean;
BEGIN
 IF action IS DISTINCT FROM current_setting('app.orca_action',true) THEN RETURN false; END IF;
 seller:=current_setting('app.actor_scope',true)='TENANT';
 owner:=seller AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']);
 admin:=current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN']);
 manager:=current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']);
 ops:=current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']);
 accountant:=current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']);
 CASE action
  WHEN 'report_options.read' THEN RETURN owner OR (seller AND public.orca_has_seller_role(ARRAY['SELLER_STAFF'])) OR admin OR manager OR ops OR accountant;
  WHEN 'report_seller.read' THEN RETURN owner OR (seller AND public.orca_has_seller_role(ARRAY['SELLER_STAFF']));
  WHEN 'report_inventory.read' THEN RETURN owner OR (manager AND public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid));
  WHEN 'report_warehouse.read' THEN RETURN (manager OR ops) AND public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid);
  WHEN 'report_carriers.read' THEN RETURN admin OR (ops AND public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid));
  WHEN 'report_finance.read' THEN RETURN admin OR accountant;
  WHEN 'report_audit.read' THEN RETURN admin;
  WHEN 'report_logs.read' THEN RETURN admin OR (manager AND public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid));
  WHEN 'report_health.read' THEN RETURN admin OR ops;
  ELSE RETURN false;
 END CASE;
END $$;
REVOKE ALL ON FUNCTION orca_report_authorized(text) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION orca_report_authorized(text) TO %I',r); END IF;
END LOOP; END $$;

ALTER FUNCTION orca_resource_allowed(text,uuid,uuid,text) RENAME TO orca_resource_allowed_before_ss1029;
CREATE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE action text:=current_setting('app.orca_action',true); own_seller boolean;
BEGIN
 IF left(action,7)='report_' THEN
  IF operation<>'read' OR NOT public.orca_report_authorized(action) THEN RETURN false; END IF;
  own_seller:=seller IS NOT NULL AND seller::text=current_setting('app.current_tenant',true);
  IF action='report_options.read' THEN
   RETURN resource='warehouse' AND (current_setting('app.actor_scope',true)='TENANT' OR public.orca_warehouse_allowed(warehouse));
  END IF;
  IF action IN ('report_seller.read','report_inventory.read') AND current_setting('app.actor_scope',true)='TENANT' THEN
   RETURN (resource='warehouse') OR (own_seller AND resource IN ('orders','inventory','lot','execution','shipment'))
    OR (own_seller AND resource='finance' AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']));
  END IF;
  IF action IN ('report_inventory.read','report_warehouse.read') THEN
   IF resource='lot' THEN RETURN public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid); END IF;
   RETURN resource IN ('warehouse','inventory','execution','asn','shipment') AND warehouse IS NOT NULL
    AND warehouse::text=current_setting('app.warehouse',true) AND public.orca_warehouse_allowed(warehouse);
  END IF;
  IF action='report_carriers.read' THEN
   RETURN (resource='carrier' AND (warehouse IS NULL OR public.orca_warehouse_allowed(warehouse))) OR (resource IN ('warehouse','shipment','execution') AND public.orca_warehouse_allowed(warehouse));
  END IF;
  IF action='report_finance.read' THEN RETURN resource IN ('finance','shipment','reconciliation','carrier_purchase','warehouse'); END IF;
  IF action='report_health.read' THEN
   RETURN resource IN ('outbox','shipment') AND (public.orca_has_platform_role(ARRAY['ORCA_ADMIN']) OR (warehouse IS NOT NULL AND public.orca_warehouse_allowed(warehouse)));
  END IF;
  RETURN false;
 END IF;
 RETURN public.orca_resource_allowed_before_ss1029(resource,seller,warehouse,operation);
END $$;
-- Renaming a function preserves policy OIDs. Rebind existing policies to the wrapper.
DO $$ DECLARE p record; q text; c text; BEGIN
 FOR p IN SELECT t.relname,pol.polname,pg_get_expr(pol.polqual,pol.polrelid) q,pg_get_expr(pol.polwithcheck,pol.polrelid) c
  FROM pg_policy pol JOIN pg_class t ON t.oid=pol.polrelid WHERE t.relnamespace='public'::regnamespace LOOP
  q=replace(p.q,'orca_resource_allowed_before_ss1029(','orca_resource_allowed(');
  c=replace(p.c,'orca_resource_allowed_before_ss1029(','orca_resource_allowed(');
  IF p.q IS DISTINCT FROM q THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,p.relname,q); END IF;
  IF p.c IS DISTINCT FROM c THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,p.relname,c); END IF;
 END LOOP;
END $$;
-- These legacy log tables have no warehouse resource column. Bind delivery reads
-- to the authorized originating outbox event; only aggregate job execution states.
-- Policies apply to request roles only, preserving fanout/worker policies verbatim.
DO $$ DECLARE roles text; BEGIN
 SELECT string_agg(format('%I',rolname),',') INTO roles FROM pg_roles WHERE rolname IN ('app_user','orca_app');
 IF roles IS NOT NULL THEN
  EXECUTE format('CREATE POLICY ss1029_health_delivery_read ON webhook_deliveries FOR SELECT TO %s USING (public.orca_report_authorized(''report_health.read'') AND EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.id=event_id AND e.tenant_id=webhook_deliveries.tenant_id))',roles);
  EXECUTE format('CREATE POLICY ss1029_health_job_read ON job_executions FOR SELECT TO %s USING (public.orca_report_authorized(''report_health.read''))',roles);
 END IF;
END $$;
COMMIT;
