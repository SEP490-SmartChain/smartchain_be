BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.bin_occupancies
  DROP CONSTRAINT bin_occupancies_pkey,
  ADD CONSTRAINT bin_occupancies_pkey PRIMARY KEY (bin_id, tenant_id);

ALTER TABLE public.putaway_tasks ADD COLUMN capacity_reserved boolean NOT NULL DEFAULT true;

CREATE INDEX inventory_stocks_bin_physical_load_idx
  ON public.inventory_stocks (bin_id,warehouse_id) WHERE on_hand_qty>0;
CREATE INDEX putaway_tasks_bin_reserved_load_idx
  ON public.putaway_tasks (to_bin_id,warehouse_id)
  WHERE capacity_reserved AND status IN ('OPEN','ASSIGNED') AND confirmed_qty<qty;

-- Resolve task measurements from physical provenance, including historical
-- putbacks that predate source_stock_id.
CREATE FUNCTION public.orca_bin_task_snapshot(task public.putaway_tasks)
RETURNS TABLE(unit_weight_g integer, unit_volume_m3 numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT s.unit_weight_g,s.unit_volume_m3
  FROM public.inventory_stocks s
  WHERE s.tenant_id=(task).tenant_id AND s.warehouse_id=(task).warehouse_id AND s.lot_id=(task).lot_id
    AND (CASE (task).task_kind
      WHEN 'INBOUND' THEN s.bin_id=(task).from_bin_id AND s.stock_state='RECEIVING'
      WHEN 'RELOCATION' THEN s.id=(task).source_stock_id
      WHEN 'PUTBACK' THEN s.id=coalesce((task).source_stock_id,(
        SELECT f.stock_id FROM public.pick_confirmations p
        JOIN public.fulfillment_item_lots f ON f.id=p.fulfillment_item_lot_id
          AND f.tenant_id=p.tenant_id AND f.warehouse_id=p.warehouse_id
        WHERE p.id=(task).pick_confirmation_id AND p.tenant_id=(task).tenant_id AND p.warehouse_id=(task).warehouse_id
      ))
      WHEN 'RETURN' THEN s.id=(
        SELECT f.stock_id FROM public.return_lines r
        JOIN public.fulfillment_item_lots f ON f.id=r.fulfillment_item_lot_id AND f.tenant_id=r.tenant_id
        WHERE r.id=(task).return_line_id AND r.tenant_id=(task).tenant_id AND f.warehouse_id=(task).warehouse_id
      )
    END)
$$;
REVOKE ALL ON FUNCTION public.orca_bin_task_snapshot(public.putaway_tasks) FROM PUBLIC;

-- Missing measures make the affected dimension unavailable.
CREATE FUNCTION public.orca_bin_load(
  warehouse uuid, bin uuid, excluded_stock uuid DEFAULT NULL, excluded_task uuid DEFAULT NULL
) RETURNS TABLE(weight numeric, volume numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  WITH loads AS (
    SELECT s.on_hand_qty::numeric AS qty, s.unit_weight_g, s.unit_volume_m3
    FROM public.inventory_stocks s
    WHERE s.warehouse_id = warehouse AND s.bin_id = bin AND s.on_hand_qty > 0
      AND s.id IS DISTINCT FROM excluded_stock
    UNION ALL
    SELECT (t.qty-t.confirmed_qty)::numeric, s.unit_weight_g, s.unit_volume_m3
    FROM public.putaway_tasks t
    LEFT JOIN LATERAL public.orca_bin_task_snapshot(t) s ON true
    WHERE t.warehouse_id = warehouse AND t.to_bin_id = bin
      AND t.status IN ('OPEN','ASSIGNED') AND t.capacity_reserved
      AND t.confirmed_qty<t.qty AND t.id IS DISTINCT FROM excluded_task
  )
  SELECT CASE WHEN bool_or(unit_weight_g IS NULL OR unit_weight_g <= 0) THEN NULL
              ELSE coalesce(sum(qty*unit_weight_g),0) END,
         CASE WHEN bool_or(unit_volume_m3 IS NULL OR unit_volume_m3 <= 0) THEN NULL
              ELSE coalesce(sum(qty*unit_volume_m3),0) END
  FROM loads
$$;
REVOKE ALL ON FUNCTION public.orca_bin_load(uuid,uuid,uuid,uuid) FROM PUBLIC;

-- A scoped aggregate is sufficient for all read models, including the seller-scoped worker.
CREATE FUNCTION public.orca_operational_bin_space(warehouse uuid, bin uuid)
RETURNS TABLE(free_weight numeric, free_volume numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN used.weight IS NULL THEN 0 ELSE greatest(b.max_weight_g-used.weight,0) END,
         CASE WHEN used.volume IS NULL THEN 0 ELSE greatest(b.max_volume_m3-used.volume,0) END
  FROM public.bin_locations b
  CROSS JOIN LATERAL public.orca_bin_load(warehouse,bin) used
  WHERE b.id=bin AND b.warehouse_id=warehouse
    AND (
      (current_setting('role')='none' AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND (rolsuper OR rolbypassrls)
      ))
      OR public.orca_putaway_worker_scope(NULL,warehouse)
      OR (
        current_setting('app.actor_scope',true)='PLATFORM'
        AND nullif(current_setting('app.current_tenant',true),'') IS NULL
        AND nullif(current_setting('app.seller_user',true),'') IS NULL
        AND warehouse::text=current_setting('app.warehouse',true)
        AND current_setting('app.orca_action',true) IN
          ('asn.read','inventory.update','putaway.read','putaway.update','mobile_inbound.read','mobile_inbound.update')
        AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
        AND public.orca_warehouse_allowed(warehouse)
      )
    )
$$;
REVOKE ALL ON FUNCTION public.orca_operational_bin_space(uuid,uuid) FROM PUBLIC;
DO $$
DECLARE principal text;
BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app','orca_worker_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=principal) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_operational_bin_space(uuid,uuid) TO %I', principal);
    END IF;
  END LOOP;
END $$;

-- The existing planner checks inbound holds together with its source evidence.
-- Other task kinds must serialize against the same bin before reserving capacity.
CREATE FUNCTION public.orca_bin_task_load_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  limits public.bin_locations;
  zone_kind public."WarehouseZoneType";
  used record;
  snapshot record;
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.capacity_reserved := true;
  ELSIF NEW.capacity_reserved IS DISTINCT FROM OLD.capacity_reserved THEN
    RAISE EXCEPTION 'Reserved capacity is managed by the database' USING ERRCODE='23514';
  END IF;
  IF NEW.task_kind='INBOUND' AND NEW.operation_key LIKE 'putaway-plan:%' THEN RETURN NEW; END IF;
  IF NEW.status NOT IN ('OPEN','ASSIGNED') OR NEW.qty<=NEW.confirmed_qty THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.to_bin_id=OLD.to_bin_id AND OLD.status IN ('OPEN','ASSIGNED')
    AND NEW.qty-NEW.confirmed_qty<=OLD.qty-OLD.confirmed_qty THEN RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' THEN
    PERFORM 1 FROM public.bin_locations WHERE id IN (OLD.to_bin_id,NEW.to_bin_id) ORDER BY id FOR UPDATE;
  END IF;
  SELECT * INTO limits FROM public.bin_locations WHERE id=NEW.to_bin_id FOR UPDATE;
  SELECT zone_type INTO zone_kind FROM public.warehouse_zones
    WHERE id=limits.zone_id AND warehouse_id=NEW.warehouse_id;
  SELECT * INTO snapshot FROM public.orca_bin_task_snapshot(NEW);
  SELECT * INTO used FROM public.orca_bin_load(NEW.warehouse_id,NEW.to_bin_id,NULL,NEW.id);
  IF snapshot.unit_weight_g IS NULL OR snapshot.unit_volume_m3 IS NULL
    OR used.weight IS NULL OR used.volume IS NULL
    OR (zone_kind NOT IN ('STORAGE','RECEIVING') AND EXISTS (
      SELECT 1 FROM public.bin_occupancies WHERE bin_id=NEW.to_bin_id AND tenant_id<>NEW.tenant_id
      UNION ALL
      SELECT 1 FROM public.putaway_tasks WHERE to_bin_id=NEW.to_bin_id AND tenant_id<>NEW.tenant_id
        AND capacity_reserved AND status IN ('OPEN','ASSIGNED') AND confirmed_qty<qty
    ))
    OR used.weight+(NEW.qty-NEW.confirmed_qty)::numeric*snapshot.unit_weight_g>limits.max_weight_g
    OR used.volume+(NEW.qty-NEW.confirmed_qty)::numeric*snapshot.unit_volume_m3>limits.max_volume_m3 THEN
    -- Cancellation still needs to record the physical return when its original
    -- bin is full. This task has no hold and its scan must still fit the bin.
    IF TG_OP='INSERT' AND NEW.task_kind='PUTBACK' AND NEW.operation_key LIKE 'cancel-putback:%'
      AND session_user='orca_worker_app' AND current_setting('app.system_job',true)='order_cancellation' THEN
      NEW.capacity_reserved := false;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Putaway capacity including open tasks is exceeded' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.orca_bin_task_load_guard() FROM PUBLIC;
CREATE TRIGGER orca_bin_task_load_guard BEFORE INSERT OR UPDATE ON public.putaway_tasks
  FOR EACH ROW EXECUTE FUNCTION public.orca_bin_task_load_guard();

-- Keep the original inventory trigger under the caller's RLS for its claim write.
-- The second trigger below validates the complete physical load.
CREATE OR REPLACE FUNCTION public.orca_stock_bin_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE warehouse_scope public."OwnershipScope"; zone_kind public."WarehouseZoneType"; lot_status public."LotStatus";
BEGIN
  IF NEW.position_kind='LEGACY_UNMAPPED' THEN RETURN NEW; END IF;
  SELECT w.ownership_scope,z.zone_type INTO warehouse_scope,zone_kind
    FROM public.bin_locations b
    JOIN public.warehouse_zones z ON z.id=b.zone_id
    JOIN public.warehouses w ON w.id=b.warehouse_id
    WHERE b.id=NEW.bin_id FOR UPDATE OF b;
  IF warehouse_scope IS DISTINCT FROM 'PLATFORM' THEN
    RAISE EXCEPTION 'ORCA stock requires a platform warehouse' USING ERRCODE='23514';
  END IF;
  SELECT status INTO lot_status FROM public.product_lots WHERE id=NEW.lot_id;
  IF NEW.stock_state='SELLABLE' AND zone_kind <> 'STORAGE' THEN
    RAISE EXCEPTION 'Sellable stock requires a storage zone' USING ERRCODE='23514';
  END IF;
  IF NEW.reserved_qty>0 AND (NEW.stock_state <> 'SELLABLE' OR lot_status NOT IN ('SELLABLE','NEAR_EXPIRY')) THEN
    RAISE EXCEPTION 'Blocked stock cannot hold reservations' USING ERRCODE='23514';
  END IF;
  IF NEW.on_hand_qty>0 OR NEW.reserved_qty>0 THEN
    INSERT INTO public.bin_occupancies(bin_id,tenant_id,warehouse_id,claimed_at,version,created_at,updated_at)
      VALUES (NEW.bin_id,NEW.tenant_id,NEW.warehouse_id,now(),1,now(),now())
      ON CONFLICT (bin_id,tenant_id) DO NOTHING;
  END IF;
  IF TG_OP='UPDATE' AND OLD.on_hand_qty>0 AND (NEW.unit_weight_g IS DISTINCT FROM OLD.unit_weight_g OR NEW.unit_volume_m3 IS DISTINCT FROM OLD.unit_volume_m3) THEN
    RAISE EXCEPTION 'Physical unit snapshot cannot change while stock remains' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.orca_stock_bin_load_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE limits public.bin_locations; used record;
BEGIN
  IF NEW.position_kind='LEGACY_UNMAPPED' OR NEW.on_hand_qty<=0 THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.bin_id=OLD.bin_id AND NEW.on_hand_qty<=OLD.on_hand_qty
    AND NEW.unit_weight_g IS NOT DISTINCT FROM OLD.unit_weight_g
    AND NEW.unit_volume_m3 IS NOT DISTINCT FROM OLD.unit_volume_m3 THEN RETURN NEW;
  END IF;
  SELECT * INTO limits FROM public.bin_locations WHERE id=NEW.bin_id FOR UPDATE;
  SELECT * INTO used FROM public.orca_bin_load(NEW.warehouse_id,NEW.bin_id,NEW.id);
  IF used.weight IS NULL OR used.volume IS NULL OR NEW.unit_weight_g IS NULL OR NEW.unit_volume_m3 IS NULL
    OR used.weight+NEW.on_hand_qty::numeric*NEW.unit_weight_g>limits.max_weight_g
    OR used.volume+NEW.on_hand_qty::numeric*NEW.unit_volume_m3>limits.max_volume_m3 THEN
    RAISE EXCEPTION 'Bin capacity exceeded' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.orca_stock_bin_load_guard() FROM PUBLIC;
CREATE TRIGGER orca_stock_bin_load_guard BEFORE INSERT OR UPDATE ON public.inventory_stocks
  FOR EACH ROW EXECUTE FUNCTION public.orca_stock_bin_load_guard();

CREATE OR REPLACE FUNCTION public.orca_bin_occupancy_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE zone_kind public."WarehouseZoneType";
BEGIN
  IF TG_OP='UPDATE' AND (NEW.bin_id,NEW.tenant_id,NEW.warehouse_id)
     IS DISTINCT FROM (OLD.bin_id,OLD.tenant_id,OLD.warehouse_id) THEN
    RAISE EXCEPTION 'Occupied bin cannot be released or reassigned' USING ERRCODE='23514';
  END IF;

  IF TG_OP='DELETE' THEN
    PERFORM 1 FROM public.bin_locations WHERE id=OLD.bin_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.inventory_stocks
        WHERE bin_id=OLD.bin_id AND tenant_id=OLD.tenant_id AND (on_hand_qty>0 OR reserved_qty>0))
      OR EXISTS (SELECT 1 FROM public.putaway_tasks
        WHERE to_bin_id=OLD.bin_id AND tenant_id=OLD.tenant_id AND status IN ('OPEN','ASSIGNED') AND confirmed_qty<qty) THEN
      RAISE EXCEPTION 'Occupied bin cannot be released or reassigned' USING ERRCODE='23514';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP='INSERT' THEN
    SELECT z.zone_type INTO zone_kind FROM public.bin_locations b
    JOIN public.warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=b.warehouse_id
    WHERE b.id=NEW.bin_id AND b.warehouse_id=NEW.warehouse_id FOR UPDATE OF b;
    IF zone_kind NOT IN ('STORAGE','RECEIVING') AND EXISTS (
      SELECT 1 FROM public.bin_occupancies WHERE bin_id=NEW.bin_id AND tenant_id<>NEW.tenant_id
      UNION ALL
      SELECT 1 FROM public.putaway_tasks WHERE to_bin_id=NEW.bin_id AND tenant_id<>NEW.tenant_id
        AND capacity_reserved AND status IN ('OPEN','ASSIGNED') AND confirmed_qty<qty
    ) THEN
      RAISE EXCEPTION 'Bin already belongs to another seller' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.orca_bin_occupancy_guard() FROM PUBLIC;
DROP TRIGGER orca_bin_occupancy_guard ON public.bin_occupancies;
CREATE TRIGGER orca_bin_occupancy_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bin_occupancies
  FOR EACH ROW EXECUTE FUNCTION public.orca_bin_occupancy_guard();

CREATE OR REPLACE FUNCTION orca_layout_integrity_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE used_weight numeric; used_volume numeric; active_zone boolean;
BEGIN
  IF current_setting('app.actor_scope',true) IN ('TENANT','PLATFORM') AND NOT public.orca_resource_allowed('warehouse_layout',NULL::uuid,NEW.warehouse_id,CASE WHEN TG_OP='INSERT' THEN 'create' ELSE 'update' END) THEN
    RAISE EXCEPTION 'Layout mutation requires assigned Manager' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME = 'warehouse_zones' THEN
    IF (NOT NEW.is_active OR NEW.zone_type IS DISTINCT FROM OLD.zone_type)
      AND EXISTS (SELECT 1 FROM public.bin_locations WHERE zone_id=OLD.id AND is_active) THEN
      RAISE EXCEPTION 'Zone has active bins' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT z.is_active AND w.status='ACTIVE' INTO active_zone FROM public.warehouse_zones z
    JOIN public.warehouses w ON w.id=z.warehouse_id WHERE z.id=NEW.zone_id AND z.warehouse_id=NEW.warehouse_id FOR UPDATE OF z;
  IF NEW.is_active AND active_zone IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Bin requires an active zone and warehouse' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF (NEW.warehouse_id,NEW.zone_id,NEW.code) IS DISTINCT FROM (OLD.warehouse_id,OLD.zone_id,OLD.code) THEN
      RAISE EXCEPTION 'Bin identity is immutable' USING ERRCODE='23514';
    END IF;
    IF NEW.max_weight_g<OLD.max_weight_g OR NEW.max_volume_m3<OLD.max_volume_m3 THEN
      SELECT weight,volume INTO used_weight,used_volume FROM public.orca_bin_load(OLD.warehouse_id,OLD.id);
      IF used_weight IS NULL OR used_volume IS NULL OR NEW.max_weight_g<used_weight OR NEW.max_volume_m3<used_volume THEN
        RAISE EXCEPTION 'Capacity is below occupancy or open work' USING ERRCODE='23514';
      END IF;
    END IF;
    IF NOT NEW.is_active AND (
      EXISTS (SELECT 1 FROM public.inventory_stocks WHERE bin_id=OLD.id AND (on_hand_qty>0 OR reserved_qty>0))
      OR EXISTS (SELECT 1 FROM public.putaway_tasks WHERE (to_bin_id=OLD.id OR from_bin_id=OLD.id) AND status IN ('OPEN','ASSIGNED'))
      OR EXISTS (SELECT 1 FROM public.bin_occupancies WHERE bin_id=OLD.id)
      OR EXISTS (SELECT 1 FROM public.fulfillment_item_lots WHERE bin_id=OLD.id AND allocated_qty>picked_qty)) THEN
      RAISE EXCEPTION 'Bin has stock, occupancy or open work' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_relocation_scan_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s public.inventory_stocks;p public.products;l public.product_lots;f public.bin_locations;b public.bin_locations;zone text;source_zone text;
 used_weight numeric;used_volume numeric;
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
 IF s.id IS NULL OR s.position_kind<>'LOT_BIN' OR s.stock_state<>NEW.stock_state OR s.stock_state NOT IN ('SELLABLE','QUARANTINE')
 OR s.version<>NEW.expected_version OR s.available_qty<NEW.qty OR b.id IS NULL OR f.id IS NULL OR f.id=b.id OR NOT f.is_active OR NOT b.is_active
 OR NOT EXISTS(SELECT 1 FROM public.warehouses WHERE id=NEW.warehouse_id AND ownership_scope='PLATFORM' AND status='ACTIVE' AND deleted_at IS NULL)
 OR (zone='QUARANTINE' AND EXISTS (
   SELECT 1 FROM public.bin_occupancies WHERE bin_id=b.id AND tenant_id<>NEW.tenant_id
 )) OR zone IS DISTINCT FROM (CASE WHEN s.stock_state='SELLABLE' THEN 'STORAGE' ELSE 'QUARANTINE' END)
 OR source_zone IS DISTINCT FROM zone OR p.id IS NULL OR l.id IS NULL
 OR (s.stock_state='SELLABLE' AND (l.status NOT IN ('SELLABLE','NEAR_EXPIRY') OR (l.expires_on IS NOT NULL AND l.expires_on<(SELECT (CURRENT_TIMESTAMP AT TIME ZONE time_zone)::date FROM public.warehouses WHERE id=NEW.warehouse_id))))
 OR NEW.sku_scan IS DISTINCT FROM p.sku OR NEW.lot_scan IS DISTINCT FROM l.lot_code
 OR NEW.from_bin_scan NOT IN(f.code,f.barcode) OR NEW.to_bin_scan NOT IN(b.code,b.barcode)
 OR NEW.operation_key NOT LIKE 'relocate:'||s.id::text||':'||NEW.actor_id::text||':%' THEN
 RAISE EXCEPTION 'Relocation source/version/scan/ownership/zone is incompatible' USING ERRCODE='23514';END IF;
 SELECT weight,volume INTO used_weight,used_volume FROM public.orca_bin_load(NEW.warehouse_id,b.id);
 IF used_weight IS NULL OR used_volume IS NULL OR used_weight+NEW.qty::numeric*s.unit_weight_g>b.max_weight_g
 OR used_volume+NEW.qty::numeric*s.unit_volume_m3>b.max_volume_m3 THEN
 RAISE EXCEPTION 'Relocation would consume committed or planned bin capacity' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.orca_putaway_bin_units(task_id uuid, bin_id uuid)
RETURNS integer LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT coalesce((
  SELECT greatest(0, least(
   t.qty - t.confirmed_qty, s.available_qty,
   floor((b.max_weight_g - used.weight) / nullif(s.unit_weight_g,0)),
   floor((b.max_volume_m3 - used.volume) / nullif(s.unit_volume_m3,0))
  ))::integer
  FROM public.putaway_tasks t
  JOIN public.receiving_records r
   ON r.id=t.receiving_record_id AND r.tenant_id=t.tenant_id AND r.warehouse_id=t.warehouse_id
  JOIN public.inventory_transactions received
   ON received.ref_id=r.id AND received.tenant_id=t.tenant_id AND received.warehouse_id=t.warehouse_id
   AND received.type='RECEIVE' AND received.ref_type='receiving_record'
   AND received.bin_id=t.from_bin_id AND received.on_hand_delta=r.accepted_qty
  JOIN public.inventory_stocks s ON s.id=received.stock_id AND s.tenant_id=t.tenant_id
   AND s.lot_id=t.lot_id AND s.bin_id=t.from_bin_id AND s.stock_state='RECEIVING'
   AND s.unit_weight_g IS NOT NULL AND s.unit_volume_m3 IS NOT NULL
  JOIN public.bin_locations b ON b.id=$2 AND b.warehouse_id=t.warehouse_id AND b.is_active
  JOIN public.warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=t.warehouse_id
   AND z.is_active AND z.zone_type='STORAGE'
  CROSS JOIN LATERAL public.orca_bin_load(t.warehouse_id,b.id,NULL,t.id) used
  WHERE t.id=$1 AND t.task_kind='INBOUND' AND t.operation_key LIKE 'putaway-plan:%'
   AND t.status='ASSIGNED' AND t.assigned_to_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
   AND current_setting('app.orca_action',true)='inventory.update'
   AND public.orca_putaway_task_ready(t.id)
   AND public.orca_putaway_staff(t.assigned_to_platform_user_id,t.warehouse_id)
   AND used.weight IS NOT NULL AND used.volume IS NOT NULL
   AND NOT EXISTS (
    SELECT 1 FROM public.inventory_stocks existing
    WHERE existing.bin_id=b.id AND existing.tenant_id=t.tenant_id AND existing.lot_id=t.lot_id
     AND (existing.stock_state<>'SELLABLE' OR
       (existing.on_hand_qty>0 AND (existing.unit_weight_g IS DISTINCT FROM s.unit_weight_g
         OR existing.unit_volume_m3 IS DISTINCT FROM s.unit_volume_m3)))
   )
   AND (s.unit_weight_g>0 OR b.max_weight_g>=used.weight)
   AND (s.unit_volume_m3>0 OR b.max_volume_m3>=used.volume)
   LIMIT 1
 ),0)
$$;

CREATE OR REPLACE FUNCTION orca_putaway_action_commit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t public.putaway_tasks; negative bigint;positive bigint;effects bigint;
BEGIN
 SELECT * INTO t FROM public.putaway_tasks WHERE id=NEW.task_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 IF t.version<>NEW.expected_version+1 OR t.assigned_to_platform_user_id IS DISTINCT FROM NEW.assignee_id
 OR (NEW.kind='ASSIGN' AND (t.status<>'ASSIGNED' OR
     (NEW.result_confirmed_qty IS NOT NULL AND t.confirmed_qty<>NEW.result_confirmed_qty))) THEN
  RAISE EXCEPTION 'Putaway evidence must commit with its task transition' USING ERRCODE='23514'; END IF;
 IF NEW.kind='CONFIRM' THEN
  SELECT count(*),sum(CASE WHEN on_hand_delta<0 THEN -on_hand_delta ELSE 0 END),sum(CASE WHEN on_hand_delta>0 THEN on_hand_delta ELSE 0 END)
   INTO effects,negative,positive FROM public.inventory_transactions
   WHERE tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id AND ref_type='putaway_task' AND ref_id=t.id
    AND type='PUTAWAY' AND actor_platform_user_id=NEW.actor_id AND lot_id=t.lot_id
    AND (
      (operation_key=NEW.operation_key||':source' AND bin_id=t.from_bin_id AND on_hand_delta<0)
      OR (operation_key=NEW.operation_key||':destination' AND bin_id=NEW.destination_bin_id AND on_hand_delta>0)
    );
  IF t.confirmed_qty<>NEW.result_confirmed_qty
   OR (t.confirmed_qty=t.qty AND t.status<>'COMPLETED')
   OR (t.confirmed_qty<t.qty AND t.status<>'ASSIGNED')
   OR effects<>2 OR negative<>NEW.qty OR positive<>NEW.qty
   OR NOT EXISTS(SELECT 1 FROM public.inventory_operation_records WHERE tenant_id=NEW.tenant_id AND operation_key=NEW.operation_key) THEN
   RAISE EXCEPTION 'Scan confirmation requires atomic paired physical ledger and durable operation' USING ERRCODE='23514'; END IF;
  -- Completing in another bin releases a hold only when nothing else needs it.
  IF t.status='COMPLETED' AND NEW.destination_bin_id<>t.to_bin_id THEN
   DELETE FROM public.bin_occupancies o
    WHERE o.bin_id=t.to_bin_id AND o.tenant_id=t.tenant_id AND o.warehouse_id=t.warehouse_id
     AND NOT EXISTS(SELECT 1 FROM public.inventory_stocks i
       WHERE i.bin_id=o.bin_id AND i.tenant_id=o.tenant_id AND (i.on_hand_qty>0 OR i.reserved_qty>0))
     AND NOT EXISTS(SELECT 1 FROM public.putaway_tasks w
       WHERE w.to_bin_id=o.bin_id AND w.tenant_id=o.tenant_id AND w.status IN ('OPEN','ASSIGNED') AND w.confirmed_qty<w.qty);
  END IF;
 END IF;
 RETURN NEW;
END $$;

-- The planning trigger has several later amendments for assignment and scan
-- evidence. Replace only the destination ownership and capacity predicates.
DO $$
DECLARE
  definition text := pg_get_functiondef('public.orca_putaway_planning_guard()'::regprocedure);
  owner_check constant text := $old$ SELECT tenant_id INTO owner FROM public.bin_occupancies WHERE bin_id=NEW.to_bin_id;
 IF b.id IS NULL OR NEW.from_bin_id=NEW.to_bin_id OR (owner IS NOT NULL AND owner<>NEW.tenant_id) THEN$old$;
  start_load constant text := '  SELECT coalesce(sum(on_hand_qty::numeric*unit_weight_g),0)';
  end_load constant text := '   RAISE EXCEPTION ''Putaway capacity including open tasks is exceeded''';
  first_pos integer;
  last_pos integer;
BEGIN
  IF strpos(definition,owner_check)=0 THEN RAISE EXCEPTION 'Expected putaway owner check'; END IF;
  definition := replace(definition,owner_check,' IF b.id IS NULL OR NEW.from_bin_id=NEW.to_bin_id THEN');
  definition := replace(definition,'Putaway destination is incompatible or belongs to another seller','Putaway destination is incompatible');
  definition := replace(definition,'; owner uuid;', ';');
  definition := replace(definition,'held_weight numeric; held_volume numeric; ', '');
  first_pos := strpos(definition,start_load);
  last_pos := strpos(definition,end_load);
  IF first_pos=0 OR last_pos<=first_pos THEN RAISE EXCEPTION 'Expected putaway load check'; END IF;
  EXECUTE overlay(definition placing $replacement$
  SELECT weight,volume INTO used_weight,used_volume
    FROM public.orca_bin_load(NEW.warehouse_id,NEW.to_bin_id,NULL,NEW.id);
  IF used_weight IS NULL OR used_volume IS NULL OR s.unit_weight_g IS NULL OR s.unit_volume_m3 IS NULL
   OR used_weight+(NEW.qty-NEW.confirmed_qty)::numeric*s.unit_weight_g>b.max_weight_g
   OR used_volume+(NEW.qty-NEW.confirmed_qty)::numeric*s.unit_volume_m3>b.max_volume_m3 THEN
$replacement$ from first_pos for last_pos-first_pos);
END $$;

CREATE OR REPLACE FUNCTION public.orca_asn_warehouse_storage_capacity(warehouse uuid)
RETURNS TABLE("warehouseId" uuid, "availableVolumeM3" text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'TENANT'
     OR current_setting('app.orca_action', true) IS DISTINCT FROM 'asn.create'
     OR NOT coalesce(public.orca_resource_allowed(
       'asn', nullif(current_setting('app.current_tenant', true), '')::uuid, warehouse, 'create'
     ), false) THEN
    RETURN;
  END IF;

  RETURN QUERY
    WITH scope AS (
      SELECT s.mode, s."warehouseIds"
      FROM public.orca_asn_warehouse_scope() s
    ), target AS (
      SELECT w.id
      FROM public.warehouses w
      WHERE w.id = warehouse
        AND w.ownership_scope = 'PLATFORM'
        AND w.status = 'ACTIVE'
        AND w.deleted_at IS NULL
        AND EXISTS (
          SELECT 1
          FROM scope sc
          WHERE sc.mode = 'LEGACY'
             OR (sc.mode = 'SELECTED' AND w.id = ANY(sc."warehouseIds"))
        )
    ), totals AS (
      SELECT CASE WHEN bool_or(used.volume IS NULL) THEN NULL
        ELSE coalesce(sum(greatest(b.max_volume_m3-used.volume,0)),0)::text END AS available
      FROM target w
      JOIN public.bin_locations b ON b.warehouse_id=w.id AND b.is_active
      JOIN public.warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=w.id
      CROSS JOIN LATERAL public.orca_bin_load(w.id,b.id) used
      WHERE z.is_active AND z.zone_type='STORAGE'
    )
    SELECT w.id, totals.available FROM target w CROSS JOIN totals;
END $$;

-- The flexible inbound migration replaced the older assignment function,
-- including its putback branches. Restore their authorization and validate the
-- physical ledger at commit so confirmation can convert the hold first.
DO $$
DECLARE
  definition text := pg_get_functiondef('public.orca_putaway_assignment_transition_guard()'::regprocedure);
  anchor constant text := ' IF OLD.operation_key NOT LIKE ''putaway-plan:%'' THEN';
  putback constant text := $branch$
 IF OLD.task_kind='PUTBACK' AND OLD.operation_key LIKE 'putback-plan:%' THEN
  IF NOT coalesce(public.orca_workflow_actor(OLD.tenant_id,OLD.warehouse_id),false)
    OR OLD.status<>'ASSIGNED' OR OLD.confirmed_qty<>0 OR NEW.version<>OLD.version+1 THEN
   RAISE EXCEPTION 'Pending authorized putback required' USING ERRCODE='42501';
  END IF;
  IF current_setting('app.orca_action',true)='execution.update'
    AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
   IF (to_jsonb(NEW)-ARRAY['to_bin_id','assigned_to_platform_user_id','updated_at','version']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['to_bin_id','assigned_to_platform_user_id','updated_at','version'])
     OR NOT public.orca_putaway_staff(NEW.assigned_to_platform_user_id,NEW.warehouse_id) THEN
    RAISE EXCEPTION 'Manager may only retarget pending putback' USING ERRCODE='42501';
   END IF;
  ELSIF current_setting('app.orca_action',true)='inventory.update'
    AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) THEN
   IF OLD.assigned_to_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
     OR NEW.status<>'COMPLETED' OR NEW.confirmed_qty<>NEW.qty
     OR (to_jsonb(NEW)-ARRAY['status','confirmed_qty','updated_at','version']) IS DISTINCT FROM
        (to_jsonb(OLD)-ARRAY['status','confirmed_qty','updated_at','version']) THEN
    RAISE EXCEPTION 'Putback confirmation requires assigned Staff' USING ERRCODE='42501';
   END IF;
  ELSE
   RAISE EXCEPTION 'Putback transition denied' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
 END IF;
 IF OLD.task_kind='PUTBACK' AND current_setting('app.orca_action',true)='inventory.update'
   AND OLD.status IN ('OPEN','ASSIGNED') AND OLD.confirmed_qty=0
   AND NEW.status='COMPLETED' AND NEW.confirmed_qty=OLD.qty AND NEW.version=OLD.version+1
   AND public.orca_putback_actor(OLD.tenant_id,OLD.warehouse_id,OLD.id)
   AND (to_jsonb(NEW)-ARRAY['confirmed_qty','status','to_bin_id','version','updated_at']) IS NOT DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['confirmed_qty','status','to_bin_id','version','updated_at']) THEN
  RETURN NEW;
 END IF;
$branch$;
BEGIN
  IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Expected non-inbound transition guard'; END IF;
  EXECUTE replace(definition,anchor,putback||anchor);
END $$;

CREATE OR REPLACE FUNCTION public.orca_putback_task_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  mutable_fields text[] := ARRAY['confirmed_qty','status','to_bin_id','version','updated_at'];
BEGIN
  IF OLD.task_kind='PUTBACK' THEN
    IF OLD.operation_key LIKE 'putback-plan:%' THEN
      mutable_fields := array_append(mutable_fields,'assigned_to_platform_user_id');
    END IF;
    IF (to_jsonb(NEW)-mutable_fields) IS DISTINCT FROM (to_jsonb(OLD)-mutable_fields) THEN
      RAISE EXCEPTION 'Putback source evidence is immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.orca_putback_commit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.task_kind='PUTBACK' AND NEW.status='COMPLETED' AND OLD.status IS DISTINCT FROM NEW.status
    AND NOT EXISTS (
      SELECT 1 FROM public.inventory_transactions t
      WHERE t.tenant_id=NEW.tenant_id AND t.warehouse_id=NEW.warehouse_id
        AND t.ref_type='putaway_task' AND t.ref_id=NEW.id AND t.type='PUTBACK'
        AND t.lot_id=NEW.lot_id AND t.bin_id=NEW.to_bin_id
        AND t.on_hand_delta=NEW.qty AND t.reserved_delta=0
        AND t.xmin::text=pg_current_xact_id()::text
        AND (NEW.operation_key NOT LIKE 'putback-plan:%'
          OR t.actor_platform_user_id=NEW.assigned_to_platform_user_id)
    ) THEN
    RAISE EXCEPTION 'Putback completion requires same-transaction physical stock evidence' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
