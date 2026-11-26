BEGIN;

-- Expose an ASN destination's aggregate capacity through the seller intake scope.
CREATE FUNCTION public.orca_asn_warehouse_storage_capacity(warehouse uuid)
RETURNS TABLE("warehouseId" uuid, "availableVolumeM3" text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'TENANT'
     OR current_setting('app.orca_action', true) IS DISTINCT FROM 'asn.create'
     OR NOT coalesce(public.orca_resource_allowed(
       'asn', nullif(current_setting('app.current_tenant', true), '')::uuid, warehouse, 'create'
     ), false) THEN
    RETURN;
  END IF;

  RETURN QUERY
    WITH target AS (
      SELECT w.id FROM public.warehouses w
      WHERE w.id = warehouse AND w.ownership_scope = 'PLATFORM'
        AND w.status = 'ACTIVE' AND w.deleted_at IS NULL
    ), bins AS (
      SELECT b.id, b.max_volume_m3
      FROM target w
      JOIN public.bin_locations b ON b.warehouse_id = w.id AND b.is_active
      JOIN public.warehouse_zones z ON z.id = b.zone_id AND z.warehouse_id = w.id
      WHERE z.is_active AND z.zone_type = 'STORAGE'
    ), occupied AS (
      SELECT s.bin_id, sum(s.on_hand_qty::numeric * s.unit_volume_m3) AS volume,
        bool_or(s.unit_volume_m3 IS NULL OR s.unit_volume_m3 <= 0) AS unknown_volume
      FROM bins b
      JOIN public.inventory_stocks s ON s.bin_id = b.id AND s.warehouse_id = warehouse
      WHERE s.on_hand_qty > 0
      GROUP BY s.bin_id
    ), reserved AS (
      SELECT t.to_bin_id, sum((t.qty - t.confirmed_qty)::numeric * s.unit_volume_m3) AS volume,
        bool_or(s.unit_volume_m3 IS NULL OR s.unit_volume_m3 <= 0) AS unknown_volume
      FROM bins b
      JOIN public.putaway_tasks t ON t.to_bin_id = b.id AND t.warehouse_id = warehouse
      LEFT JOIN public.inventory_stocks s ON s.tenant_id = t.tenant_id
        AND s.warehouse_id = warehouse AND s.lot_id = t.lot_id
        AND s.bin_id = t.from_bin_id AND s.stock_state = 'RECEIVING'
      WHERE t.task_kind = 'INBOUND' AND t.status IN ('OPEN', 'ASSIGNED')
        AND t.qty > t.confirmed_qty
      GROUP BY t.to_bin_id
    ), totals AS (
      SELECT CASE
        WHEN coalesce(bool_or(o.unknown_volume), false)
          OR coalesce(bool_or(r.unknown_volume), false) THEN NULL
        ELSE coalesce(sum(greatest(b.max_volume_m3 - coalesce(o.volume, 0)
          - coalesce(r.volume, 0), 0)), 0)::text
      END AS available
      FROM bins b
      LEFT JOIN occupied o ON o.bin_id = b.id
      LEFT JOIN reserved r ON r.to_bin_id = b.id
    )
    SELECT w.id, totals.available FROM target w CROSS JOIN totals;
END $$;

REVOKE ALL ON FUNCTION public.orca_asn_warehouse_storage_capacity(uuid) FROM PUBLIC;
DO $$
DECLARE principal text;
BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_asn_warehouse_storage_capacity(uuid) TO %I', principal
      );
    END IF;
  END LOOP;
END $$;

COMMIT;
