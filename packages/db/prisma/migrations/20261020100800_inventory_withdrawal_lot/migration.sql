BEGIN;
CREATE FUNCTION orca_inventory_order_lot(item_ref uuid,seller uuid,warehouse uuid)
RETURNS TABLE(kind text,"requestedLotId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT o.kind::text,o.requested_lot_id FROM public.fulfillment_order_items i
 JOIN public.fulfillment_orders f ON f.id=i.fulfillment_order_id AND f.tenant_id=i.tenant_id
 JOIN public.orders o ON o.id=f.parent_order_id AND o.tenant_id=f.tenant_id
 WHERE i.id=item_ref AND i.tenant_id=seller AND i.warehouse_id=warehouse
 AND (public.orca_allocation_scope(seller,warehouse) OR
  (public.orca_pick_actor(warehouse) AND current_setting('app.orca_action',true)='inventory.update'))
$$;
REVOKE ALL ON FUNCTION orca_inventory_order_lot(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_inventory_order_lot(uuid,uuid,uuid) TO orca_worker_app;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT EXECUTE ON FUNCTION orca_inventory_order_lot(uuid,uuid,uuid) TO app_user; END IF; END $$;
COMMIT;
