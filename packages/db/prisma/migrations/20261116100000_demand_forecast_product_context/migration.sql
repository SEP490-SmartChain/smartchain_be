BEGIN;
SET LOCAL lock_timeout = '3s';

-- UC-164 market research needs only the SKU display name; same worker guard as
-- orca_demand_forecast_history, and no other product column is exposed.
CREATE FUNCTION public.orca_demand_forecast_product_name(
  p_seller_id uuid,
  p_product_id uuid
) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  product_name text;
BEGIN
  IF session_user <> 'orca_worker_app'
    OR current_setting('app.actor_scope', true) IS DISTINCT FROM 'SYSTEM'
    OR current_setting('app.system_job', true) IS DISTINCT FROM 'demand_forecast'
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'inventory.read'
    OR nullif(btrim(current_setting('app.job_id', true)), '') IS NULL
    OR nullif(current_setting('app.seller_user', true), '') IS NOT NULL
    OR nullif(current_setting('app.platform_user', true), '') IS NOT NULL
    OR p_seller_id IS NULL
    OR p_seller_id::text IS DISTINCT FROM lower(nullif(current_setting('app.current_tenant', true), ''))
  THEN
    RAISE EXCEPTION 'Demand forecast product context is outside the worker scope' USING ERRCODE = '42501';
  END IF;

  SELECT p.name INTO product_name
  FROM public.products p
  JOIN public.tenants t ON t.id = p.tenant_id
  WHERE p.tenant_id = p_seller_id AND p.id = p_product_id
    AND p.is_active AND p.deleted_at IS NULL
    AND t.status = 'ACTIVE' AND t.deleted_at IS NULL;
  RETURN product_name;
END;
$$;

REVOKE ALL ON FUNCTION public.orca_demand_forecast_product_name(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orca_demand_forecast_product_name(uuid, uuid) TO orca_worker_app;

COMMIT;
