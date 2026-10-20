-- SS-1022. Additive, no historical stock reconstruction or fee backfill.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE billing_daily_runs (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 business_date date NOT NULL,
 contract_id uuid NOT NULL,
 cutoff_at timestamptz NOT NULL,
 snapshot_ids uuid[] NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,business_date),
 FOREIGN KEY(tenant_id,contract_id) REFERENCES seller_contracts(tenant_id,id) ON DELETE RESTRICT
);
ALTER TABLE billing_daily_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_daily_runs FORCE ROW LEVEL SECURITY;
CREATE TABLE billing_period_closures (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 period_key text NOT NULL CHECK(period_key~'^\d{4}-(0[1-9]|1[0-2])$'),
 invoice_ids uuid[] NOT NULL,
 closed_at timestamptz NOT NULL,
 UNIQUE(tenant_id,period_key)
);
ALTER TABLE billing_period_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_period_closures FORCE ROW LEVEL SECURITY;
ALTER TABLE invoice_lines ADD COLUMN ledger_entry_id uuid;
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_adjustment_source_fk
 FOREIGN KEY(tenant_id,ledger_entry_id) REFERENCES seller_ledger_entries(tenant_id,id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX invoice_adjustment_source_unique ON invoice_lines(ledger_entry_id);
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_line_single_source
 CHECK(billable_event_id IS NULL OR ledger_entry_id IS NULL);

CREATE FUNCTION orca_billing_cycle_scope(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND current_setting('app.system_job',true) IN ('billing_daily','billing_monthly')
 AND current_setting('app.orca_action',true)='finance.create'
 AND nullif(current_setting('app.job_id',true),'') IS NOT NULL
 AND nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
 AND (seller IS NULL OR seller::text=current_setting('app.current_tenant',true))
$$;
REVOKE ALL ON FUNCTION orca_billing_cycle_scope(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_billing_cycle_scope(uuid) TO PUBLIC;

-- Preserve all prior guards and function OID references in policies.
ALTER FUNCTION orca_resource_allowed(text,uuid,uuid,text) RENAME TO orca_resource_allowed_before_ss1022;
CREATE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.system_job',true) IN ('billing_daily','billing_monthly') THEN
  IF NOT public.orca_billing_cycle_scope(seller) THEN RETURN false; END IF;
  RETURN (resource IN ('contract','tariff','service_tariff') AND operation='read')
   OR (resource='finance' AND (operation IN ('read','create') OR
      (current_setting('app.system_job',true)='billing_monthly' AND operation='update')))
   OR (resource='outbox' AND operation IN ('read','create'));
 END IF;
 RETURN public.orca_resource_allowed_before_ss1022(resource,seller,warehouse,operation);
END $$;
DO $$ DECLARE p record; q text; c text; BEGIN
 FOR p IN SELECT tab.relname,pol.polname,pg_get_expr(pol.polqual,pol.polrelid) q,
  pg_get_expr(pol.polwithcheck,pol.polrelid) c FROM pg_policy pol JOIN pg_class tab ON tab.oid=pol.polrelid
  WHERE tab.relnamespace='public'::regnamespace LOOP
  q:=replace(p.q,'orca_resource_allowed_before_ss1022(','orca_resource_allowed(');
  c:=replace(p.c,'orca_resource_allowed_before_ss1022(','orca_resource_allowed(');
  IF p.q IS DISTINCT FROM q THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,p.relname,q); END IF;
  IF p.c IS DISTINCT FROM c THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,p.relname,c); END IF;
 END LOOP;
END $$;
CREATE POLICY billing_run_scope ON billing_daily_runs FOR ALL
 USING(orca_resource_allowed('finance',tenant_id,NULL::uuid,'read'))
 WITH CHECK(orca_billing_cycle_scope(tenant_id) AND current_setting('app.system_job',true)='billing_daily');
CREATE POLICY billing_run_guard ON billing_daily_runs AS RESTRICTIVE FOR ALL
 USING(orca_resource_allowed('finance',tenant_id,NULL::uuid,'read'))
 WITH CHECK(orca_billing_cycle_scope(tenant_id) AND current_setting('app.system_job',true)='billing_daily');
GRANT SELECT,INSERT ON billing_daily_runs,inventory_daily_snapshots TO orca_worker_app;
GRANT SELECT ON invoices,invoice_lines,payment_obligations,payment_allocations,payment_transactions TO orca_worker_app;
GRANT INSERT ON invoices,invoice_lines,payment_obligations TO orca_worker_app;
GRANT UPDATE(status,issued_at,updated_at,version) ON invoices TO orca_worker_app;
GRANT SELECT,INSERT ON billing_period_closures TO orca_worker_app;
CREATE POLICY billing_close_scope ON billing_period_closures FOR ALL
 USING(orca_resource_allowed('finance',tenant_id,NULL::uuid,'read'))
 WITH CHECK(orca_resource_allowed('finance',tenant_id,NULL::uuid,'create'));
CREATE POLICY billing_close_guard ON billing_period_closures AS RESTRICTIVE FOR ALL
 USING(orca_resource_allowed('finance',tenant_id,NULL::uuid,'read'))
 WITH CHECK(orca_resource_allowed('finance',tenant_id,NULL::uuid,'create'));
DO $$ DECLARE role_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('GRANT SELECT,INSERT ON billing_period_closures TO %I',role_name);
  END IF;
 END LOOP;
END $$;

CREATE FUNCTION orca_billing_sellers(after_id uuid) RETURNS TABLE(id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT t.id FROM public.tenants t
 WHERE session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='billing_schedule'
 AND current_setting('app.orca_action',true)='finance.read'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND (after_id IS NULL OR t.id>after_id) AND t.deleted_at IS NULL
 AND EXISTS(SELECT 1 FROM public.seller_contracts c WHERE c.tenant_id=t.id
   AND c.status IN ('ACCEPTED','CONFIRMED','TERMINATING','TERMINATED'))
 ORDER BY t.id LIMIT 100
$$;
REVOKE ALL ON FUNCTION orca_billing_sellers(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_billing_sellers(uuid) TO orca_worker_app;

-- Approved cross-module read model. Only frozen physical volume, no SKU price/PII.
CREATE FUNCTION orca_billing_stock(seller uuid)
RETURNS TABLE(warehouse_id uuid,product_id uuid,qty bigint,volume numeric,basis jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_billing_cycle_scope(seller) OR current_setting('app.system_job',true)<>'billing_daily' THEN
  RAISE EXCEPTION 'Storage read model requires its scoped worker' USING ERRCODE='42501';
 END IF;
 IF EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.tenant_id=seller AND s.on_hand_qty>0
  AND (s.position_kind<>'LOT_BIN' OR s.unit_volume_m3 IS NULL OR s.unit_volume_m3<=0)) THEN
  RAISE EXCEPTION 'Positive stock requires reconciled frozen volume' USING ERRCODE='23514';
 END IF;
 RETURN QUERY SELECT s.warehouse_id,s.product_id,sum(s.on_hand_qty)::bigint,
   sum(s.on_hand_qty*s.unit_volume_m3),
   jsonb_agg(jsonb_build_object('stockId',s.id,'lotId',s.lot_id,'binId',s.bin_id,
    'qty',s.on_hand_qty,'unitVolumeM3',s.unit_volume_m3::text,'state',s.stock_state) ORDER BY s.id)
 FROM public.inventory_stocks s WHERE s.tenant_id=seller AND s.on_hand_qty>0
 GROUP BY s.warehouse_id,s.product_id ORDER BY s.warehouse_id,s.product_id;
END $$;
REVOKE ALL ON FUNCTION orca_billing_stock(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_billing_stock(uuid) TO orca_worker_app;

CREATE FUNCTION orca_billing_run_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Daily billing capture is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER billing_run_immutable BEFORE UPDATE OR DELETE ON billing_daily_runs
 FOR EACH ROW EXECUTE FUNCTION orca_billing_run_immutable();
CREATE TRIGGER billing_close_immutable BEFORE UPDATE OR DELETE ON billing_period_closures
 FOR EACH ROW EXECUTE FUNCTION orca_billing_run_immutable();

-- A boolean completion barrier, including intents hidden from human outbox readers.
CREATE FUNCTION orca_billing_pending(seller uuid,period_end timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT (public.orca_billing_cycle_scope(seller) OR
  (current_setting('app.actor_scope',true)='PLATFORM'
   AND current_setting('app.orca_action',true)='finance.create'
   AND current_setting('app.current_tenant',true)=seller::text
   AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']))) THEN
  RAISE EXCEPTION 'Invoice close authority required' USING ERRCODE='42501';
 END IF;
 RETURN EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.tenant_id=seller
  AND e.type='billing.service_requested' AND e.status<>'PUBLISHED'
  AND (e.payload->>'eventAt')::timestamptz<period_end);
END $$;
REVOKE ALL ON FUNCTION orca_billing_pending(uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_billing_pending(uuid,timestamptz) TO PUBLIC;
COMMIT;
