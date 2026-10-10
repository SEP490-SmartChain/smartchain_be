BEGIN;
SET LOCAL lock_timeout = '10s';

-- Trigger-only checks see all occupants so an admin's warehouse action cannot
-- undercount stock hidden by resource RLS. No stock rows leave this function.
CREATE FUNCTION orca_layout_integrity_guard() RETURNS trigger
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
    SELECT coalesce(sum(on_hand_qty::numeric*unit_weight_g),0),coalesce(sum(on_hand_qty::numeric*unit_volume_m3),0)
      INTO used_weight,used_volume FROM public.inventory_stocks WHERE bin_id=OLD.id;
    IF NEW.max_weight_g < used_weight OR NEW.max_volume_m3 < used_volume THEN
      RAISE EXCEPTION 'Capacity is below occupancy' USING ERRCODE='23514';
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
REVOKE ALL ON FUNCTION orca_layout_integrity_guard() FROM PUBLIC;
CREATE TRIGGER orca_zone_layout_guard BEFORE UPDATE ON warehouse_zones FOR EACH ROW EXECUTE FUNCTION orca_layout_integrity_guard();
CREATE TRIGGER orca_bin_layout_guard BEFORE INSERT OR UPDATE ON bin_locations FOR EACH ROW EXECUTE FUNCTION orca_layout_integrity_guard();
COMMIT;
