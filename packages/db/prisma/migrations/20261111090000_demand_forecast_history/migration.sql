BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE FUNCTION public.orca_demand_forecast_history(
  p_seller_id uuid,
  p_product_id uuid,
  p_window_start date,
  p_window_end date
) RETURNS TABLE ("date" text, "provinceCode" text, units double precision)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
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
    OR NOT EXISTS (
      SELECT 1
      FROM public.products p
      JOIN public.tenants t ON t.id = p.tenant_id
      WHERE p.tenant_id = p_seller_id AND p.id = p_product_id
        AND p.is_active AND p.deleted_at IS NULL
        AND t.status = 'ACTIVE' AND t.deleted_at IS NULL
    )
  THEN
    RAISE EXCEPTION 'Demand forecast history is outside the worker scope' USING ERRCODE = '42501';
  END IF;

  IF p_window_start IS NULL OR p_window_end IS NULL
    OR NOT isfinite(p_window_start) OR NOT isfinite(p_window_end)
    OR p_window_end <= p_window_start OR p_window_end - p_window_start > 180
  THEN
    RAISE EXCEPTION 'Invalid demand forecast history window' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT to_char((f.handed_over_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD'),
    o.to_province_code::text, sum(i.qty)::double precision
  FROM public.fulfillment_order_items i
  JOIN public.fulfillment_orders f ON f.id = i.fulfillment_order_id AND f.tenant_id = i.tenant_id
  JOIN public.orders o ON o.id = f.parent_order_id AND o.tenant_id = f.tenant_id
  WHERE i.tenant_id = p_seller_id AND i.product_id = p_product_id
    AND o.kind = 'SALES'
    AND f.handed_over_at >= (p_window_start::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
    AND f.handed_over_at < (p_window_end::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
  GROUP BY 1, 2
  ORDER BY 1, 2;
END;
$$;

REVOKE ALL ON FUNCTION public.orca_demand_forecast_history(uuid, uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orca_demand_forecast_history(uuid, uuid, date, date) TO orca_worker_app;

COMMIT;
