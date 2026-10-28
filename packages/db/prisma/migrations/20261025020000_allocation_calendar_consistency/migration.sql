BEGIN;
SET LOCAL lock_timeout = '5s';

-- Use the same calendar as the fulfillment insert guard. A warehouse outside
-- operating hours must not be planned and then fail repeatedly at insertion.
CREATE OR REPLACE FUNCTION orca_allocation_warehouse_eligible(warehouse uuid, at_time timestamptz)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE facts jsonb;
BEGIN
  IF NOT public.orca_allocation_scope(NULL, warehouse) THEN RETURN false; END IF;
  facts := public.orca_warehouse_calendar_facts(warehouse, at_time);
  RETURN coalesce((facts->>'allocationEligible')::boolean, false);
END $$;

REVOKE ALL ON FUNCTION orca_allocation_warehouse_eligible(uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_allocation_warehouse_eligible(uuid,timestamptz) TO orca_worker_app;
COMMIT;
