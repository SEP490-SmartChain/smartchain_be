BEGIN;

-- Warehouse pickers need the seller's order reference, but must not receive
-- row access to the seller's order (which also contains financial/address data).
CREATE FUNCTION public.orca_pick_order_codes(warehouse uuid, parent_ids uuid[])
RETURNS TABLE(parent_order_id uuid, external_order_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT o.id, o.external_order_code
  FROM public.orders o
  WHERE o.id = ANY(coalesce(parent_ids, ARRAY[]::uuid[]))
    AND current_setting('app.actor_scope',true)='PLATFORM'
    AND current_setting('app.orca_action',true)='execution.read'
    AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
    AND public.orca_pick_actor(warehouse)
    AND EXISTS (
      SELECT 1 FROM public.fulfillment_orders f
      WHERE f.parent_order_id=o.id
        AND f.tenant_id=o.tenant_id
        AND f.warehouse_id=warehouse
    )
$$;
REVOKE ALL ON FUNCTION public.orca_pick_order_codes(uuid,uuid[]) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
    GRANT EXECUTE ON FUNCTION public.orca_pick_order_codes(uuid,uuid[]) TO app_user;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_worker_app') THEN
    GRANT EXECUTE ON FUNCTION public.orca_pick_order_codes(uuid,uuid[]) TO orca_worker_app;
  END IF;
END $$;

COMMIT;
