BEGIN;
SET LOCAL lock_timeout='3s';

-- The scan principal is restricted to one seller, the read action and this job.
CREATE FUNCTION orca_replenishment_worker(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='replenishment_scan'
 AND current_setting('app.orca_action',true)='inventory.read'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND EXISTS(SELECT 1 FROM tenants t WHERE t.id=seller AND t.deleted_at IS NULL)
$$;
CREATE FUNCTION orca_replenishment_reader(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.orca_action',true)='inventory.read' AND (
  (current_setting('app.actor_scope',true)='TENANT'
   AND nullif(current_setting('app.platform_user',true),'') IS NULL
   AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
   AND orca_has_seller_role(ARRAY['SELLER_OWNER','SELLER_STAFF']))
  OR orca_replenishment_worker(seller))
$$;
REVOKE ALL ON FUNCTION orca_replenishment_worker(uuid),orca_replenishment_reader(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_replenishment_worker(uuid),orca_replenishment_reader(uuid) TO PUBLIC;

-- No order identities, customer fields, money or notification recipients in these read models.
CREATE FUNCTION orca_replenishment_sales(seller uuid,sku uuid,window_start timestamptz,window_end timestamptz)
RETURNS TABLE("provinceCode" text,quantity double precision,samples integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT o.to_province_code,SUM(i.qty)::double precision,COUNT(DISTINCT f.id)::integer
 FROM fulfillment_order_items i
 JOIN fulfillment_orders f ON f.id=i.fulfillment_order_id AND f.tenant_id=i.tenant_id
 JOIN orders o ON o.id=f.parent_order_id AND o.tenant_id=f.tenant_id
 WHERE orca_replenishment_reader(seller) AND i.tenant_id=seller AND i.product_id=sku
 AND window_end>window_start AND window_end-window_start<=interval '30 days'
 AND o.kind='SALES' AND f.handed_over_at>=window_start AND f.handed_over_at<window_end
 GROUP BY o.to_province_code
$$;
CREATE FUNCTION orca_replenishment_settings(seller uuid)
RETURNS TABLE("scopeKey" text,"transitDays" integer,"bufferDays" integer,"lowStockEnabled" boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT scope_key,transit_days,buffer_days,low_stock_enabled FROM inventory_notification_settings
 WHERE tenant_id=seller AND orca_replenishment_reader(seller)
$$;
REVOKE ALL ON FUNCTION orca_replenishment_sales(uuid,uuid,timestamptz,timestamptz),orca_replenishment_settings(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_replenishment_sales(uuid,uuid,timestamptz,timestamptz),orca_replenishment_settings(uuid) TO PUBLIC;

CREATE FUNCTION orca_replenishment_stock(seller uuid,sku uuid,at_time timestamptz)
RETURNS TABLE("warehouseId" uuid,quantity double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT s.warehouse_id,SUM(s.available_qty)::double precision
 FROM inventory_stocks s JOIN products p ON p.id=s.product_id AND p.tenant_id=s.tenant_id
 JOIN warehouses w ON w.id=s.warehouse_id JOIN product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id
 JOIN bin_locations b ON b.id=s.bin_id AND b.warehouse_id=s.warehouse_id
 JOIN warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=s.warehouse_id
 WHERE orca_replenishment_reader($1) AND s.tenant_id=$1 AND s.product_id=$2
 AND s.position_kind='LOT_BIN' AND s.stock_state='SELLABLE' AND p.is_active AND p.deleted_at IS NULL
 AND w.ownership_scope='PLATFORM' AND w.status='ACTIVE' AND w.deleted_at IS NULL
 AND b.is_active AND z.is_active AND z.zone_type='STORAGE' AND l.status IN ('SELLABLE','NEAR_EXPIRY')
 AND NOT EXISTS(SELECT 1 FROM warehouse_blackouts d WHERE d.warehouse_id=w.id AND d.start_at<=at_time AND d.end_at>at_time)
 AND (NOT p.track_expiry OR (l.expires_on>(at_time AT TIME ZONE w.time_zone)::date
  AND l.expires_on>=(at_time AT TIME ZONE w.time_zone)::date+p.min_outbound_days))
 GROUP BY s.warehouse_id
$$;
REVOKE ALL ON FUNCTION orca_replenishment_stock(uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_replenishment_stock(uuid,uuid,timestamptz) TO PUBLIC;

CREATE FUNCTION orca_replenishment_sellers(after_id uuid) RETURNS TABLE("tenantId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT DISTINCT p.tenant_id FROM products p JOIN tenants t ON t.id=p.tenant_id
 WHERE session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='replenishment_discovery'
 AND current_setting('app.orca_action',true)='inventory.read'
 AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.is_active
 AND (after_id IS NULL OR p.tenant_id>after_id) ORDER BY p.tenant_id LIMIT 100
$$;
REVOKE ALL ON FUNCTION orca_replenishment_sellers(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_replenishment_sellers(uuid) TO orca_worker_app;

-- Extend only SELECT, never physical stock writes, for the seller-bound scan.
DO $$ DECLARE r record;p record;scope text;BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('products','tenant_id'),('warehouses','nullif(current_setting(''app.current_tenant'',true),'''')::uuid'),
  ('inventory_alerts','tenant_id'),('inventory_notification_settings','tenant_id'),('forecasts','tenant_id')
 ) AS v(tbl,seller) LOOP
  scope=format('orca_replenishment_worker(%s)',r.seller);
  IF r.tbl='forecasts' THEN scope=scope||' AND model_version=''FORMULA_30D''';END IF;
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS qual FROM pg_policy WHERE polrelid=r.tbl::regclass AND polcmd='r' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR (%s))',p.polname,r.tbl,coalesce(p.qual,'false'),scope);
  END LOOP;
  EXECUTE format('CREATE POLICY replenishment_read ON %I FOR SELECT USING (%s)',r.tbl,scope);
 END LOOP;
END $$;
GRANT SELECT ON products,warehouses,inventory_alerts,inventory_notification_settings,forecasts TO orca_worker_app;
GRANT INSERT,UPDATE ON forecasts TO orca_worker_app;

-- Forecast writes and immutable source-backed stock.low events only.
DO $$ DECLARE r record;p record;BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('forecasts','a','orca_replenishment_worker(tenant_id) AND model_version=''FORMULA_30D'' AND horizon_days=30'),
 ('forecasts','w','orca_replenishment_worker(tenant_id) AND model_version=''FORMULA_30D'' AND horizon_days=30'),
 ('inventory_alerts','a','orca_replenishment_worker(tenant_id) AND topic=''stock.low'' AND lot_id IS NULL AND dedup_key=''low_stock:''||tenant_id::text||'':''||business_date::text'),
 ('outbox_events','a','orca_replenishment_worker(tenant_id) AND type=''stock.low'' AND aggregate_type=''inventory_stock'' AND owner_scope=''TENANT'' AND EXISTS(SELECT 1 FROM inventory_alerts a WHERE a.id=outbox_events.id AND a.tenant_id=outbox_events.tenant_id AND a.product_id=outbox_events.aggregate_id AND a.warehouse_id=outbox_events.warehouse_id AND a.topic=''stock.low'')')
 ) AS v(tbl,cmd,scope) LOOP
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS qual,pg_get_expr(polwithcheck,polrelid) AS check_qual FROM pg_policy WHERE polrelid=r.tbl::regclass AND polcmd::text=r.cmd LOOP
   IF r.cmd='a' THEN
    EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (CASE WHEN current_setting(''app.system_job'',true)=''replenishment_scan'' THEN (%s) ELSE (%s) END)',p.polname,r.tbl,r.scope,coalesce(p.check_qual,'false'));
   ELSE
    EXECUTE format('ALTER POLICY %I ON %I USING (CASE WHEN current_setting(''app.system_job'',true)=''replenishment_scan'' THEN (%s) ELSE (%s) END) WITH CHECK (CASE WHEN current_setting(''app.system_job'',true)=''replenishment_scan'' THEN (%s) ELSE (%s) END)',p.polname,r.tbl,r.scope,coalesce(p.qual,'false'),r.scope,coalesce(p.check_qual,p.qual,'false'));
   END IF;
  END LOOP;
  IF r.cmd='a' THEN EXECUTE format('CREATE POLICY replenishment_insert ON %I FOR INSERT WITH CHECK (%s)',r.tbl,r.scope);
  ELSE EXECUTE format('CREATE POLICY replenishment_update ON %I FOR UPDATE USING (%s) WITH CHECK (%s)',r.tbl,r.scope,r.scope);END IF;
 END LOOP;
END $$;

CREATE FUNCTION orca_replenishment_digest_scope(seller uuid,business_day date,body jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT orca_replenishment_worker(seller) AND body->>'businessDate'=business_day::text
 AND jsonb_typeof(body->'alerts')='array'
 AND EXISTS(SELECT 1 FROM jsonb_array_elements(body->'alerts') e JOIN inventory_alerts a
   ON a.id=(e->>'alertId')::uuid AND a.tenant_id=seller AND a.business_date=business_day AND a.payload=e)
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(body->'alerts') e WHERE NOT EXISTS(
   SELECT 1 FROM inventory_alerts a WHERE a.id=(e->>'alertId')::uuid AND a.tenant_id=seller AND a.business_date=business_day AND a.payload=e))
$$;
REVOKE ALL ON FUNCTION orca_replenishment_digest_scope(uuid,date,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_replenishment_digest_scope(uuid,date,jsonb) TO PUBLIC;
DO $$ DECLARE p record;scope text:='orca_replenishment_digest_scope(tenant_id,business_date,payload)';definition text;BEGIN
 FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) AS qual,pg_get_expr(polwithcheck,polrelid) AS check_qual FROM pg_policy WHERE polrelid='inventory_notification_digests'::regclass AND polcmd IN ('r','a','w') LOOP
  IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON inventory_notification_digests USING ((%s) OR (%s))',p.polname,coalesce(p.qual,'false'),scope);
  ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON inventory_notification_digests WITH CHECK ((%s) OR (%s))',p.polname,coalesce(p.check_qual,'false'),scope);
  ELSE EXECUTE format('ALTER POLICY %I ON inventory_notification_digests USING ((%s) OR (%s)) WITH CHECK ((%s) OR (%s))',p.polname,coalesce(p.qual,'false'),scope,coalesce(p.check_qual,p.qual,'false'),scope);END IF;
 END LOOP;
 -- Preserve the delivery transition guard while sharing the source-backed append path.
 definition:=pg_get_functiondef('orca_inventory_digest_guard()'::regprocedure);
 IF strpos(definition,'current_setting(''app.system_job'',true)=''expiry_scan''')=0 THEN RAISE EXCEPTION 'Unexpected digest guard definition';END IF;
 definition:=replace(definition,'current_setting(''app.system_job'',true)=''expiry_scan''','current_setting(''app.system_job'',true) IN (''expiry_scan'',''replenishment_scan'')');
 definition:=replace(definition,'orca_expiry_digest_scope(NEW.tenant_id,NEW.business_date,NEW.payload)','(orca_expiry_digest_scope(NEW.tenant_id,NEW.business_date,NEW.payload) OR orca_replenishment_digest_scope(NEW.tenant_id,NEW.business_date,NEW.payload))');
 EXECUTE definition;
END $$;
CREATE POLICY replenishment_digest_read ON inventory_notification_digests FOR SELECT USING(orca_replenishment_digest_scope(tenant_id,business_date,payload));
CREATE POLICY replenishment_digest_insert ON inventory_notification_digests FOR INSERT WITH CHECK(orca_replenishment_digest_scope(tenant_id,business_date,payload));
CREATE POLICY replenishment_digest_update ON inventory_notification_digests FOR UPDATE USING(orca_replenishment_digest_scope(tenant_id,business_date,payload)) WITH CHECK(orca_replenishment_digest_scope(tenant_id,business_date,payload));
COMMIT;
