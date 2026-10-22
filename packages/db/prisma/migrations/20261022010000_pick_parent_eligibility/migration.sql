BEGIN;
SET LOCAL lock_timeout = '5s';
-- Only a readiness bit leaves this function; Staff gains no orders SELECT policy.
CREATE FUNCTION orca_pick_parent_ready(parcel uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE own public.fulfillment_orders; parent public.orders;
BEGIN
 SELECT * INTO own FROM public.fulfillment_orders WHERE id = parcel;
 IF own.id IS NULL OR public.orca_pick_actor(own.warehouse_id) IS NOT TRUE THEN
  RETURN false;
 END IF;
 IF public.orca_pick_wave_worker_scope(own.warehouse_id) IS NOT TRUE
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) IS NOT TRUE
 AND NOT EXISTS (
  SELECT 1 FROM public.fulfillment_order_items i
  JOIN public.fulfillment_item_lots l ON l.fulfillment_item_id = i.id
  JOIN public.pick_waves w ON w.id = l.pick_wave_id
  WHERE i.fulfillment_order_id = own.id
   AND w.assigned_to_platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid
 ) THEN RETURN false; END IF;
 SELECT * INTO parent FROM public.orders WHERE id = own.parent_order_id FOR UPDATE;
 RETURN parent.id IS NOT NULL AND parent.status::text = 'ALLOCATED' AND parent.hold_reason IS NULL;
END $$;
REVOKE ALL ON FUNCTION orca_pick_parent_ready(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_pick_parent_ready(uuid) TO orca_worker_app;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
  GRANT EXECUTE ON FUNCTION orca_pick_parent_ready(uuid) TO app_user;
 END IF;
END $$;
COMMIT;
