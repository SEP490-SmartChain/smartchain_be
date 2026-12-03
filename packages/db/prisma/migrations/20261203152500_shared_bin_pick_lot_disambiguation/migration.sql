-- ORCA-SHARED-BIN-001 / UC-82: shared operational STORAGE bins can hold multiple sellers'
-- products that share a catalog SKU or manufacturer barcode (e.g., DCT-*). When the picker
-- confirms the lot as well, disambiguate native SKU/barcode scans by the scanned lot so
-- distinct receipt/seller lots succeed while truly identical (SKU/barcode + lot_code) pairs
-- in the same bin still require an ORCA-scoped QR (ORCA:SKU:<productId> or ORCA:LOT:<lotId>).
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.orca_pick_native_barcode_allowed(
  line_id uuid,
  scanned text,
  lot_scanned text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.fulfillment_item_lots line
    JOIN public.pick_waves wave
      ON wave.id = line.pick_wave_id
     AND wave.warehouse_id = line.warehouse_id
    JOIN public.products own
      ON own.id = line.product_id
     AND own.tenant_id = line.tenant_id
    JOIN public.product_lots own_lot
      ON own_lot.id = line.lot_id
     AND own_lot.tenant_id = line.tenant_id
     AND own_lot.product_id = line.product_id
    WHERE line.id = $1
      AND (own.sku = $2 OR own.barcode = $2)
      AND current_setting('app.actor_scope', true) = 'PLATFORM'
      AND current_setting('app.orca_action', true) = 'inventory.update'
      AND nullif(current_setting('app.current_tenant', true), '') IS NULL
      AND nullif(current_setting('app.seller_user', true), '') IS NULL
      AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
      AND line.warehouse_id = nullif(current_setting('app.warehouse', true), '')::uuid
      AND public.orca_warehouse_allowed(line.warehouse_id)
      AND wave.assigned_to_platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid
      AND (
        coalesce(btrim($3), '') = 'ORCA:LOT:' || line.lot_id::text
        OR NOT EXISTS (
          SELECT 1
          FROM public.inventory_stocks s
          JOIN public.products other
            ON other.id = s.product_id
           AND other.tenant_id = s.tenant_id
          JOIN public.product_lots other_lot
            ON other_lot.id = s.lot_id
           AND other_lot.tenant_id = s.tenant_id
           AND other_lot.product_id = s.product_id
          WHERE s.warehouse_id = line.warehouse_id
            AND s.bin_id = line.bin_id
            AND s.on_hand_qty > 0
            AND s.product_id <> line.product_id
            AND (other.sku = $2 OR other.barcode = $2)
            AND (
              coalesce(btrim($3), '') = ''
              OR (own_lot.lot_code = btrim($3) AND other_lot.lot_code = btrim($3))
            )
        )
      )
  )
$$;

CREATE OR REPLACE FUNCTION public.orca_pick_native_barcode_allowed(
  line_id uuid,
  scanned text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  SELECT public.orca_pick_native_barcode_allowed(line_id, scanned, NULL::text);
$$;

REVOKE ALL ON FUNCTION
  public.orca_pick_native_barcode_allowed(uuid, text),
  public.orca_pick_native_barcode_allowed(uuid, text, text)
FROM PUBLIC;

DO $$ DECLARE principal text; BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_pick_native_barcode_allowed(uuid, text), public.orca_pick_native_barcode_allowed(uuid, text, text) TO %I',
        principal
      );
    END IF;
  END LOOP;
END $$;

COMMIT;
