BEGIN;
SET LOCAL lock_timeout='5s';
-- Bounded read projection: validate live Owner authority once, then read only
-- the requested seller's eligible stock. No balances, credentials or recipient PII.
CREATE FUNCTION orca_withdrawal_choices(seller uuid,selected_warehouse uuid,selected_product uuid,selected_lot uuid,after_warehouse uuid,after_product uuid,after_lot uuid)
RETURNS TABLE("warehouseId" uuid,"warehouseName" text,"productId" uuid,sku text,"productName" text,"lotId" uuid,"lotCode" text,"availableQty" integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.orca_action',true) IS DISTINCT FROM 'withdrawal.create'
 OR seller IS NULL OR public.orca_withdrawal_scope(seller) IS NOT TRUE
 THEN RAISE EXCEPTION 'Live Seller Owner withdrawal scope required' USING ERRCODE='42501'; END IF;
 RETURN QUERY
 SELECT w.id,w.name::text,p.id,p.sku::text,p.name::text,l.id,l.lot_code::text,sum(s.available_qty)::integer
 FROM public.inventory_stocks s
 JOIN public.warehouses w ON w.id=s.warehouse_id
 JOIN public.products p ON p.id=s.product_id AND p.tenant_id=s.tenant_id
 JOIN public.product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id AND l.product_id=p.id
 JOIN public.bin_locations b ON b.id=s.bin_id AND b.warehouse_id=s.warehouse_id
 JOIN public.warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=s.warehouse_id
 WHERE s.tenant_id=seller AND s.position_kind='LOT_BIN' AND s.stock_state='SELLABLE' AND s.available_qty>0
 AND w.status='ACTIVE' AND w.deleted_at IS NULL AND p.is_active AND p.deleted_at IS NULL
 AND b.is_active AND z.is_active AND z.zone_type='STORAGE' AND l.status IN ('SELLABLE','NEAR_EXPIRY')
 AND NOT EXISTS(SELECT 1 FROM public.cycle_count_lines line JOIN public.cycle_counts c ON c.id=line.cycle_count_id
  WHERE line.stock_id=s.id AND line.tenant_id=seller AND line.warehouse_id=s.warehouse_id
  AND c.status<>'POSTED' AND c.movement_cutoff_ref LIKE 'pick-short:%')
 AND (NOT p.track_expiry OR (l.expires_on IS NOT NULL AND l.expires_on>(now() AT TIME ZONE w.time_zone)::date
  AND l.expires_on>=(now() AT TIME ZONE w.time_zone)::date+p.min_outbound_days))
 AND (selected_warehouse IS NULL OR (w.id,p.id,l.id)=(selected_warehouse,selected_product,selected_lot))
 AND (after_warehouse IS NULL OR (w.id,p.id,l.id)>(after_warehouse,after_product,after_lot))
 GROUP BY w.id,w.name,p.id,p.sku,p.name,l.id,l.lot_code ORDER BY w.id,p.id,l.id LIMIT 201;
END $$;
REVOKE ALL ON FUNCTION orca_withdrawal_choices(uuid,uuid,uuid,uuid,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_withdrawal_choices(uuid,uuid,uuid,uuid,uuid,uuid,uuid) TO app_user;
COMMIT;
