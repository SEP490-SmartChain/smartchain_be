BEGIN;
SET LOCAL lock_timeout='3s';
-- AlterTable
ALTER TABLE "inventory_reservations" ADD COLUMN     "reallocation_required_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "inventory_alerts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "lot_id" UUID,
    "topic" TEXT NOT NULL,
    "business_date" DATE NOT NULL,
    "dedup_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_notification_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID,
    "scope_key" TEXT NOT NULL,
    "expiry_enabled" BOOLEAN NOT NULL DEFAULT true,
    "low_stock_enabled" BOOLEAN NOT NULL DEFAULT true,
    "warning_days" INTEGER,
    "transit_days" INTEGER NOT NULL DEFAULT 0,
    "buffer_days" INTEGER NOT NULL DEFAULT 5,
    "email_recipient" TEXT,
    "zalo_recipient" TEXT,
    "channels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_notification_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_notification_digests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "business_date" DATE NOT NULL,
    "channel" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "claim_ref" TEXT,
    "claimed_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_notification_digests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "inventory_alerts_tenant_id_business_date_warehouse_id_idx" ON "inventory_alerts"("tenant_id", "business_date", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_alerts_tenant_id_dedup_key_key" ON "inventory_alerts"("tenant_id", "dedup_key");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_notification_settings_tenant_id_scope_key_key" ON "inventory_notification_settings"("tenant_id", "scope_key");

-- CreateIndex
CREATE INDEX "inventory_notification_digests_status_business_date_idx" ON "inventory_notification_digests"("status", "business_date");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_notification_digests_tenant_id_business_date_chan_key" ON "inventory_notification_digests"("tenant_id", "business_date", "channel");

-- AddForeignKey
ALTER TABLE "inventory_alerts" ADD CONSTRAINT "inventory_alerts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_alerts" ADD CONSTRAINT "inventory_alerts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_alerts" ADD CONSTRAINT "inventory_alerts_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_alerts" ADD CONSTRAINT "inventory_alerts_tenant_id_lot_id_product_id_fkey" FOREIGN KEY ("tenant_id", "lot_id", "product_id") REFERENCES "product_lots"("tenant_id", "id", "product_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_notification_settings" ADD CONSTRAINT "inventory_notification_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_notification_settings" ADD CONSTRAINT "inventory_notification_settings_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_notification_digests" ADD CONSTRAINT "inventory_notification_digests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE inventory_notification_settings ADD CONSTRAINT notification_setting_scope CHECK (
 (warehouse_id IS NULL AND scope_key='seller') OR scope_key=warehouse_id::text);
ALTER TABLE inventory_notification_settings ADD CONSTRAINT notification_setting_values CHECK (
 transit_days BETWEEN 0 AND 365 AND buffer_days BETWEEN 0 AND 365 AND (warning_days IS NULL OR warning_days BETWEEN 0 AND 36500)
 AND channels <@ ARRAY['EMAIL','ZALO']::text[]);
ALTER TABLE inventory_notification_digests ADD CONSTRAINT digest_status_check CHECK (
 status IN ('PENDING','CLAIMED','DELIVERED','FAILED','UNKNOWN') AND attempts>=0 AND channel IN ('EMAIL','ZALO'));
ALTER TABLE inventory_alerts ADD CONSTRAINT inventory_alert_topic_check CHECK(topic IN ('lot.near_expiry','stock.low'));

CREATE FUNCTION orca_expiry_scope(seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='expiry_scan' AND current_setting('app.orca_action',true)='lot.update'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND EXISTS(SELECT 1 FROM product_lots l WHERE l.id::text=current_setting('app.job_id',true)
  AND l.tenant_id::text=current_setting('app.current_tenant',true) AND (seller IS NULL OR l.tenant_id=seller)
  AND (warehouse IS NULL OR EXISTS(SELECT 1 FROM inventory_stocks s WHERE s.lot_id=l.id AND s.tenant_id=l.tenant_id AND s.warehouse_id=warehouse)))
$$;
CREATE FUNCTION orca_expiry_discovery(lot uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='expiry_scan' AND current_setting('app.orca_action',true)='lot.read'
 AND nullif(current_setting('app.job_id',true),'') IS NULL AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND EXISTS(SELECT 1 FROM product_lots l JOIN products p ON p.id=l.product_id AND p.tenant_id=l.tenant_id
 WHERE l.id=lot AND p.track_expiry AND EXISTS(SELECT 1 FROM inventory_stocks s WHERE s.lot_id=l.id AND s.tenant_id=l.tenant_id AND s.on_hand_qty>0))
$$;
REVOKE ALL ON FUNCTION orca_expiry_scope(uuid,uuid),orca_expiry_discovery(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_expiry_scope(uuid,uuid),orca_expiry_discovery(uuid) TO PUBLIC;

DO $$ DECLARE row record;p record;scope text;discovery text;expr text;check_expr text;BEGIN
 FOR row IN SELECT * FROM (VALUES
 ('product_lots','tenant_id','NULL::uuid','rw'),('products','tenant_id','NULL::uuid','r'),
 ('inventory_stocks','tenant_id','warehouse_id','rw'),('inventory_reservations','tenant_id','warehouse_id','rw'),
 ('bin_locations','NULL::uuid','warehouse_id','rw'),('warehouse_zones','NULL::uuid','warehouse_id','r'),
 ('warehouses','NULL::uuid','id','r'),('outbox_events','tenant_id','warehouse_id','a')
 ) AS list(table_name,seller_column,warehouse_column,commands) LOOP
  scope=format('public.orca_expiry_scope(%s,%s)',row.seller_column,row.warehouse_column);
  IF row.table_name='product_lots' THEN scope=scope||' AND id::text=current_setting(''app.job_id'',true)'; END IF;
  IF row.table_name='products' THEN scope=scope||' AND id IN (SELECT product_id FROM product_lots WHERE id::text=current_setting(''app.job_id'',true))'; END IF;
  IF row.table_name='inventory_stocks' THEN scope=scope||' AND lot_id::text=current_setting(''app.job_id'',true)'; END IF;
  IF row.table_name='inventory_reservations' THEN scope=scope||' AND stock_id IN (SELECT id FROM inventory_stocks WHERE lot_id::text=current_setting(''app.job_id'',true))'; END IF;
  discovery=CASE WHEN row.table_name='product_lots' THEN 'public.orca_expiry_discovery(id)' ELSE 'false' END;
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) AS qual,pg_get_expr(polwithcheck,polrelid) AS check_qual FROM pg_policy WHERE polrelid=row.table_name::regclass LOOP
   IF strpos(row.commands,p.polcmd::text)=0 THEN CONTINUE; END IF;
   expr=format('CASE WHEN current_setting(''app.system_job'',true)=''expiry_scan'' THEN ((%s) OR (%s)) ELSE (%s) END',scope,CASE WHEN p.polcmd='r' THEN discovery ELSE 'false' END,coalesce(p.qual,'false'));
   check_expr=format('CASE WHEN current_setting(''app.system_job'',true)=''expiry_scan'' THEN (%s) ELSE (%s) END',scope,coalesce(p.check_qual,p.qual,'false'));
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,row.table_name,expr);
   ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,row.table_name,check_expr);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,row.table_name,expr,check_expr);END IF;
  END LOOP;
 END LOOP;
END $$;
CREATE FUNCTION orca_expiry_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.system_job',true) IS DISTINCT FROM 'expiry_scan' THEN RETURN NEW;END IF;
 IF TG_TABLE_NAME='product_lots' THEN
  IF OLD.status IN ('QUARANTINE','RECALLED') AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'Expiry cannot remove another block' USING ERRCODE='42501';END IF;
  IF (to_jsonb(NEW)-ARRAY['status','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','updated_at']) THEN RAISE EXCEPTION 'Expiry cannot rewrite lot evidence' USING ERRCODE='42501';END IF;
 ELSIF TG_TABLE_NAME='inventory_reservations' THEN
  IF (to_jsonb(NEW)-ARRAY['reallocation_required_at','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['reallocation_required_at','version','updated_at']) THEN RAISE EXCEPTION 'Expiry cannot release or consume stock' USING ERRCODE='42501';END IF;
 ELSIF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'Expiry cannot edit physical stock or layout' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['product_lots','inventory_stocks','inventory_reservations','bin_locations'] LOOP
 EXECUTE format('CREATE TRIGGER orca_expiry_write_guard BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION orca_expiry_write_guard()',t);END LOOP;
END $$;
CREATE FUNCTION orca_expiry_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.system_job',true)='expiry_scan' AND (
 NOT public.orca_expiry_scope(NEW.tenant_id,NEW.warehouse_id) OR NEW.type<>'lot.near_expiry'
 OR NEW.aggregate_id::text<>current_setting('app.job_id',true) OR NEW.owner_scope<>'TENANT'
 OR NEW.payload->>'eventId' IS DISTINCT FROM NEW.id::text
 OR NEW.payload->>'tenantId' IS DISTINCT FROM NEW.tenant_id::text
 OR NEW.payload->>'warehouseId' IS DISTINCT FROM NEW.warehouse_id::text
 OR NEW.payload->'payload'->>'lotId' IS DISTINCT FROM current_setting('app.job_id',true)) THEN
 RAISE EXCEPTION 'Expiry can only publish scoped lot alerts' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_expiry_event_guard BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION orca_expiry_event_guard();

CREATE FUNCTION orca_notification_setting_allowed(seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT (current_setting('app.actor_scope',true)='TENANT' AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid AND orca_has_seller_role(ARRAY['SELLER_OWNER']))
 OR (current_setting('app.actor_scope',true)='PLATFORM' AND warehouse IS NOT NULL AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid AND orca_has_platform_role(ARRAY['OPS_DISPATCHER']) AND orca_warehouse_allowed(warehouse))
$$;
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['inventory_alerts','inventory_notification_settings','inventory_notification_digests'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);END LOOP;
END $$;
CREATE POLICY alert_read ON inventory_alerts FOR SELECT USING(orca_resource_allowed('inventory',tenant_id,warehouse_id,'read') OR orca_expiry_scope(tenant_id,warehouse_id));
CREATE POLICY alert_insert ON inventory_alerts FOR INSERT WITH CHECK(orca_expiry_scope(tenant_id,warehouse_id) AND lot_id::text=current_setting('app.job_id',true));
CREATE POLICY setting_read ON inventory_notification_settings FOR SELECT USING(
 (current_setting('app.orca_action',true) IN ('stock_notification.read','stock_notification.create','stock_notification.update') AND orca_notification_setting_allowed(tenant_id,warehouse_id)) OR orca_expiry_scope(tenant_id,warehouse_id));
CREATE POLICY setting_insert ON inventory_notification_settings FOR INSERT WITH CHECK(current_setting('app.orca_action',true)='stock_notification.create' AND orca_notification_setting_allowed(tenant_id,warehouse_id));
CREATE POLICY setting_update ON inventory_notification_settings FOR UPDATE USING(current_setting('app.orca_action',true)='stock_notification.update' AND orca_notification_setting_allowed(tenant_id,warehouse_id)) WITH CHECK(orca_notification_setting_allowed(tenant_id,warehouse_id));
CREATE POLICY digest_read ON inventory_notification_digests FOR SELECT USING(current_setting('app.actor_scope',true)='TENANT' AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid AND current_setting('app.orca_action',true)='stock_notification.read' AND orca_has_seller_role(ARRAY['SELLER_OWNER']));
GRANT SELECT (id,tenant_id,track_expiry,min_outbound_days,near_expiry_days) ON products TO orca_worker_app;
GRANT SELECT ON product_lots,inventory_stocks,inventory_reservations,bin_locations,warehouse_zones,warehouses,inventory_alerts,inventory_notification_settings TO orca_worker_app;
GRANT UPDATE(status,version,updated_at) ON product_lots TO orca_worker_app;
GRANT UPDATE(reallocation_required_at,version,updated_at) ON inventory_reservations TO orca_worker_app;
GRANT UPDATE(id) ON inventory_stocks,bin_locations TO orca_worker_app;
GRANT INSERT ON inventory_alerts TO orca_worker_app;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
 GRANT SELECT,INSERT,UPDATE ON inventory_notification_settings TO app_user;
 GRANT SELECT ON inventory_alerts,inventory_notification_digests TO app_user;
END IF;END $$;
COMMIT;
