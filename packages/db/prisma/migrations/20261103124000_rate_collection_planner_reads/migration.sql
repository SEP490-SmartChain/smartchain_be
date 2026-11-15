BEGIN;
SET LOCAL lock_timeout = '5s';

-- 20261103121000 was edited after it had been applied, so databases that ran the earlier
-- revision only allow rate_collection to read carrier_purchase and carrier. The sample planner
-- also reads warehouses, orders and fulfillment orders; without these grants it saw zero warehouses.
CREATE OR REPLACE FUNCTION orca_system_job_allowed(job text,resource text,operation text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT (job='rate_collection' AND (
      (resource='carrier_purchase' AND operation IN ('read','create','update'))
      OR (resource='carrier' AND operation='read')
      OR (resource='warehouse' AND operation='read')
      OR (resource='orders' AND operation='read')
      OR (resource='execution' AND operation='read')
    )) OR public.orca_system_job_allowed_before_rate_collection(job,resource,operation);
$$;

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_worker_app') THEN
    GRANT SELECT ON admin_divisions,carrier_location_mappings,carrier_services TO orca_worker_app;
    GRANT SELECT ON warehouses,orders,fulfillment_orders,carrier_rate_cards,carrier_zones TO orca_worker_app;
  END IF;
END $$;

COMMIT;
