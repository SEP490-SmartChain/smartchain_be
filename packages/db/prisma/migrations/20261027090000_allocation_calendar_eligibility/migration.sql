BEGIN;
SET LOCAL lock_timeout = '5s';

-- Allocation must use the same operating-hours/calendar/capacity decision as
-- the final fulfillment write guard, so an unavailable nearest warehouse does
-- not abort a plan that could use another warehouse. Preserve the worker scope
-- and existing EXECUTE grants; the private aggregate remains inaccessible.
CREATE OR REPLACE FUNCTION orca_allocation_warehouse_eligible(warehouse uuid, at_time timestamptz)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN public.orca_allocation_scope(NULL, warehouse)
    THEN coalesce((public.orca_warehouse_calendar_facts(warehouse, at_time)->>'allocationEligible')::boolean, false)
    ELSE false END
$$;

COMMIT;
