BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE relocation_proofs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,warehouse_id uuid NOT NULL,
 source_stock_id uuid NOT NULL,to_bin_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 expected_version integer NOT NULL CHECK(expected_version>0),operation_key text NOT NULL CHECK(length(operation_key)<=160),
 request_hash text NOT NULL CHECK(request_hash~'^[a-f0-9]{64}$'),from_bin_scan text NOT NULL CHECK(length(from_bin_scan) BETWEEN 1 AND 128),
 to_bin_scan text NOT NULL CHECK(length(to_bin_scan) BETWEEN 1 AND 128),sku_scan text NOT NULL CHECK(length(sku_scan) BETWEEN 1 AND 128),
 lot_scan text NOT NULL CHECK(length(lot_scan) BETWEEN 1 AND 128),qty integer NOT NULL CHECK(qty>0),reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
 stock_state "StockState" NOT NULL CHECK(stock_state IN ('SELLABLE','QUARANTINE')),created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(tenant_id,source_stock_id,warehouse_id) REFERENCES inventory_stocks(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(to_bin_id,warehouse_id) REFERENCES bin_locations(id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 UNIQUE(tenant_id,operation_key),UNIQUE(source_stock_id,expected_version)
);
CREATE INDEX relocation_proofs_warehouse_id_source_stock_id_idx ON relocation_proofs(warehouse_id,source_stock_id);

-- UC-44 operational SKU read model is backed by mapped stock in the assigned warehouse.
-- It grants no generic inventory.read action and exposes no financial projection.
CREATE OR REPLACE FUNCTION orca_putaway_product(seller uuid,product uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_putaway_allowed(nullif(current_setting('app.warehouse',true),'')::uuid)
 AND (EXISTS(SELECT 1 FROM public.putaway_tasks t JOIN public.product_lots l ON l.id=t.lot_id AND l.tenant_id=t.tenant_id
 WHERE t.tenant_id=seller AND l.product_id=product AND t.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
 AND t.operation_key LIKE 'putaway-plan:%'
 AND (public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) OR t.status='OPEN'
 OR t.assigned_to_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid))
 OR EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.tenant_id=seller AND s.product_id=product
 AND s.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid AND s.position_kind='LOT_BIN'
 AND s.stock_state IN ('SELLABLE','QUARANTINE') AND s.on_hand_qty>0))
$$;
-- The internal destination filter must see occupancy owners in this exact warehouse.
-- They are never returned to the caller; hiding them would advertise another Seller's bin as empty.
DO $$ DECLARE p record;expr text;BEGIN
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) qual FROM pg_policy WHERE polrelid='bin_occupancies'::regclass AND polcmd='r' LOOP
  expr=format('(%s) OR public.orca_putaway_allowed(warehouse_id)',coalesce(p.qual,'false'));
  EXECUTE format('ALTER POLICY %I ON bin_occupancies USING(%s)',p.polname,expr);
 END LOOP;
END $$;
ALTER TABLE relocation_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE relocation_proofs FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read ON relocation_proofs FOR SELECT USING(current_setting('app.orca_action',true)='inventory.update' AND public.orca_resource_allowed('inventory',tenant_id,warehouse_id,'update'));
CREATE POLICY orca_read_guard ON relocation_proofs AS RESTRICTIVE FOR SELECT USING(current_setting('app.orca_action',true)='inventory.update' AND public.orca_resource_allowed('inventory',tenant_id,warehouse_id,'update'));
CREATE POLICY orca_create ON relocation_proofs FOR INSERT WITH CHECK(current_setting('app.orca_action',true)='inventory.update' AND public.orca_resource_allowed('inventory',tenant_id,warehouse_id,'update'));
CREATE POLICY orca_create_guard ON relocation_proofs AS RESTRICTIVE FOR INSERT WITH CHECK(current_setting('app.orca_action',true)='inventory.update' AND public.orca_resource_allowed('inventory',tenant_id,warehouse_id,'update'));
CREATE POLICY orca_update_guard ON relocation_proofs AS RESTRICTIVE FOR UPDATE USING(false);
CREATE POLICY orca_delete_guard ON relocation_proofs AS RESTRICTIVE FOR DELETE USING(false);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT SELECT,INSERT ON relocation_proofs TO app_user; END IF; END $$;

CREATE FUNCTION orca_relocation_scan_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s public.inventory_stocks;p public.products;l public.product_lots;f public.bin_locations;b public.bin_locations;zone text;source_zone text;
 used_weight numeric;used_volume numeric;held_weight numeric;held_volume numeric;owner uuid;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Relocation scan evidence is immutable' USING ERRCODE='23514';END IF;
 IF current_setting('app.actor_scope',true)<>'PLATFORM' OR current_setting('app.orca_action',true)<>'inventory.update'
 OR NEW.actor_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
 OR NEW.warehouse_id IS DISTINCT FROM nullif(current_setting('app.warehouse',true),'')::uuid
 OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
 OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
 OR NOT public.orca_warehouse_allowed(NEW.warehouse_id) THEN RAISE EXCEPTION 'Live assigned relocation actor is required' USING ERRCODE='42501';END IF;
 SELECT * INTO s FROM public.inventory_stocks WHERE id=NEW.source_stock_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 PERFORM 1 FROM public.bin_locations WHERE id IN(s.bin_id,NEW.to_bin_id) AND warehouse_id=NEW.warehouse_id ORDER BY id FOR UPDATE;
 SELECT * INTO s FROM public.inventory_stocks WHERE id=NEW.source_stock_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 SELECT * INTO f FROM public.bin_locations WHERE id=s.bin_id AND warehouse_id=NEW.warehouse_id;
 SELECT * INTO b FROM public.bin_locations WHERE id=NEW.to_bin_id AND warehouse_id=NEW.warehouse_id;
 SELECT zone_type::text INTO zone FROM public.warehouse_zones WHERE id=b.zone_id AND warehouse_id=NEW.warehouse_id AND is_active;
 SELECT zone_type::text INTO source_zone FROM public.warehouse_zones WHERE id=f.zone_id AND warehouse_id=NEW.warehouse_id AND is_active;
 SELECT * INTO p FROM public.products WHERE id=s.product_id AND tenant_id=s.tenant_id;
 SELECT * INTO l FROM public.product_lots WHERE id=s.lot_id AND tenant_id=s.tenant_id;
 SELECT tenant_id INTO owner FROM public.bin_occupancies WHERE bin_id=b.id;
 IF s.id IS NULL OR s.position_kind<>'LOT_BIN' OR s.stock_state<>NEW.stock_state OR s.stock_state NOT IN ('SELLABLE','QUARANTINE')
 OR s.version<>NEW.expected_version OR s.available_qty<NEW.qty OR b.id IS NULL OR f.id IS NULL OR f.id=b.id OR NOT f.is_active OR NOT b.is_active
 OR NOT EXISTS(SELECT 1 FROM public.warehouses WHERE id=NEW.warehouse_id AND ownership_scope='PLATFORM' AND status='ACTIVE' AND deleted_at IS NULL)
 OR (owner IS NOT NULL AND owner<>NEW.tenant_id) OR zone IS DISTINCT FROM (CASE WHEN s.stock_state='SELLABLE' THEN 'STORAGE' ELSE 'QUARANTINE' END)
 OR source_zone IS DISTINCT FROM zone OR p.id IS NULL OR l.id IS NULL
 OR (s.stock_state='SELLABLE' AND (l.status NOT IN ('SELLABLE','NEAR_EXPIRY') OR (l.expires_on IS NOT NULL AND l.expires_on<(SELECT (CURRENT_TIMESTAMP AT TIME ZONE time_zone)::date FROM public.warehouses WHERE id=NEW.warehouse_id))))
 OR NEW.sku_scan IS DISTINCT FROM p.sku OR NEW.lot_scan IS DISTINCT FROM l.lot_code
 OR NEW.from_bin_scan NOT IN(f.code,f.barcode) OR NEW.to_bin_scan NOT IN(b.code,b.barcode)
 OR NEW.operation_key NOT LIKE 'relocate:'||s.id::text||':'||NEW.actor_id::text||':%' THEN
 RAISE EXCEPTION 'Relocation source/version/scan/ownership/zone is incompatible' USING ERRCODE='23514';END IF;
 SELECT coalesce(sum(on_hand_qty::numeric*unit_weight_g),0),coalesce(sum(on_hand_qty::numeric*unit_volume_m3),0)
 INTO used_weight,used_volume FROM public.inventory_stocks WHERE bin_id=b.id;
 SELECT coalesce(sum((t.qty-t.confirmed_qty)::numeric*i.unit_weight_g),0),coalesce(sum((t.qty-t.confirmed_qty)::numeric*i.unit_volume_m3),0)
 INTO held_weight,held_volume FROM public.putaway_tasks t JOIN public.inventory_stocks i ON i.tenant_id=t.tenant_id AND i.lot_id=t.lot_id AND i.bin_id=t.from_bin_id AND i.stock_state='RECEIVING'
 WHERE t.to_bin_id=b.id AND t.task_kind='INBOUND' AND t.status IN ('OPEN','ASSIGNED');
 IF used_weight+held_weight+NEW.qty::numeric*s.unit_weight_g>b.max_weight_g
 OR used_volume+held_volume+NEW.qty::numeric*s.unit_volume_m3>b.max_volume_m3 THEN
 RAISE EXCEPTION 'Relocation would consume committed or planned bin capacity' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_relocation_scan_guard BEFORE INSERT OR UPDATE OR DELETE ON relocation_proofs FOR EACH ROW EXECUTE FUNCTION orca_relocation_scan_guard();
CREATE FUNCTION orca_relocation_commit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE negative bigint;positive bigint;effects bigint;s public.inventory_stocks;
BEGIN
 SELECT * INTO s FROM public.inventory_stocks WHERE id=NEW.source_stock_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 SELECT count(*),
 count(*) FILTER(WHERE on_hand_delta=-NEW.qty AND stock_id=NEW.source_stock_id AND bin_id=s.bin_id AND product_id=s.product_id AND lot_id=s.lot_id AND reserved_delta=0),
 count(*) FILTER(WHERE on_hand_delta=NEW.qty AND stock_id<>NEW.source_stock_id AND bin_id=NEW.to_bin_id AND product_id=s.product_id AND lot_id=s.lot_id AND reserved_delta=0)
 INTO effects,negative,positive FROM public.inventory_transactions WHERE tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id
 AND ref_type='stock_move' AND ref_id=NEW.source_stock_id AND type='RELOCATE' AND operation_key LIKE NEW.operation_key||':%' AND actor_platform_user_id=NEW.actor_id;
 IF effects<>2 OR negative<>1 OR positive<>1 OR NOT EXISTS(SELECT 1 FROM public.inventory_operation_records WHERE tenant_id=NEW.tenant_id AND operation_key=NEW.operation_key) THEN
 RAISE EXCEPTION 'Relocation proof requires paired physical ledger and durable operation' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER orca_relocation_commit_guard AFTER INSERT ON relocation_proofs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_relocation_commit_guard();
REVOKE ALL ON FUNCTION orca_relocation_scan_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION orca_relocation_commit_guard() FROM PUBLIC;
COMMIT;
