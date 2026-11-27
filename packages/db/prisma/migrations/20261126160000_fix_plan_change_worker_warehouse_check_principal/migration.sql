BEGIN;

CREATE OR REPLACE FUNCTION public.orca_plan_change_worker_warehouse_check(selected_ids uuid[])
RETURNS TABLE("allSelectedActive" boolean, "requiredWarehouseIds" uuid[])
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
  expected_count integer := coalesce(cardinality(selected_ids), 0);
  active_count integer := 0;
  required_ids uuid[];
BEGIN
  IF seller IS NULL
     OR session_user IS DISTINCT FROM 'orca_worker_app'
     OR current_setting('app.actor_scope', true) IS DISTINCT FROM 'SYSTEM'
     OR nullif(current_setting('app.seller_user', true), '') IS NOT NULL
     OR nullif(current_setting('app.platform_user', true), '') IS NOT NULL
     OR current_setting('app.system_job', true) IS DISTINCT FROM 'commercial_plan_change'
     OR nullif(current_setting('app.job_id', true), '') IS NULL
     OR current_setting('app.orca_action', true) IS DISTINCT FROM 'contract.update' THEN
    RETURN;
  END IF;

  IF expected_count > 0 THEN
    SELECT count(DISTINCT w.id)::integer
    INTO active_count
    FROM public.warehouses w
    WHERE w.id = ANY(selected_ids)
      AND w.ownership_scope = 'PLATFORM'
      AND w.status = 'ACTIVE'
      AND w.deleted_at IS NULL;
  END IF;

  SELECT coalesce(array_agg(u.warehouse_id ORDER BY u.warehouse_id), ARRAY[]::uuid[])
  INTO required_ids
  FROM (
    SELECT s.warehouse_id
    FROM public.inventory_stocks s
    WHERE s.tenant_id = seller AND s.on_hand_qty > 0
    UNION
    SELECT a.warehouse_id
    FROM public.inbound_shipments a
    WHERE a.tenant_id = seller
      AND a.status IN ('SUBMITTED', 'ARRIVED', 'RECEIVING', 'DISCREPANCY', 'READY_FOR_PUTAWAY')
  ) u;

  RETURN QUERY SELECT (active_count = expected_count), required_ids;
END $$;

REVOKE ALL ON FUNCTION public.orca_plan_change_worker_warehouse_check(uuid[]) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_worker_app') THEN
    GRANT EXECUTE ON FUNCTION public.orca_plan_change_worker_warehouse_check(uuid[]) TO orca_worker_app;
  END IF;
END $$;

COMMIT;
