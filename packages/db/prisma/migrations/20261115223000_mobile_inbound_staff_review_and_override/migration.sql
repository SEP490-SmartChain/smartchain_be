-- Mobile inbound Standard V2: WAREHOUSE_STAFF performs the routine self-review
-- and may choose the scanned storage bin. The Manager still has the same
-- permissions and can review/override periodically.
--
-- Product decision recorded in this session: routine receiving must not wait
-- for a Manager approval gate.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. Review: allow assigned Staff to execute asn_review.create.
DO $$
DECLARE definition text;
BEGIN
  SELECT pg_get_functiondef('public.orca_asn_review_allowed(uuid,text)'::regprocedure)
    INTO definition;
  definition := replace(
    definition,
    'ARRAY[''WAREHOUSE_MANAGER'']',
    'ARRAY[''WAREHOUSE_MANAGER'',''WAREHOUSE_STAFF'']'
  );
  EXECUTE definition;
END $$;

-- 2. Bin override: the mobile client only scans the destination bin, so Staff
--    may move a planned task to that physical storage bin before confirmation.
DO $$
DECLARE definition text;
BEGIN
  SELECT pg_get_functiondef('public.orca_putaway_override_guard()'::regprocedure)
    INTO definition;
  definition := replace(
    definition,
    'ARRAY[''WAREHOUSE_MANAGER'']',
    'ARRAY[''WAREHOUSE_MANAGER'',''WAREHOUSE_STAFF'']'
  );
  EXECUTE definition;
END $$;

DO $$
DECLARE definition text;
BEGIN
  SELECT pg_get_functiondef('public.orca_putaway_transition_guard()'::regprocedure)
    INTO definition;
  definition := replace(
    definition,
    'ARRAY[''WAREHOUSE_MANAGER'']',
    'ARRAY[''WAREHOUSE_MANAGER'',''WAREHOUSE_STAFF'']'
  );
  EXECUTE definition;
END $$;

DO $$
DECLARE definition text;
BEGIN
  SELECT pg_get_functiondef('public.orca_putaway_override_occupancy(uuid,uuid,uuid)'::regprocedure)
    INTO definition;
  definition := replace(
    definition,
    'ARRAY[''WAREHOUSE_MANAGER'']',
    'ARRAY[''WAREHOUSE_MANAGER'',''WAREHOUSE_STAFF'']'
  );
  EXECUTE definition;
END $$;

-- 3. Policy projection for putaway_bin_overrides.
DROP POLICY IF EXISTS orca_read ON public.putaway_bin_overrides;
CREATE POLICY orca_read ON public.putaway_bin_overrides FOR SELECT
  USING (public.orca_putaway_allowed(warehouse_id)
    AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF']));

DROP POLICY IF EXISTS orca_read_guard ON public.putaway_bin_overrides;
CREATE POLICY orca_read_guard ON public.putaway_bin_overrides AS RESTRICTIVE FOR SELECT
  USING (public.orca_putaway_allowed(warehouse_id)
    AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF']));

DROP POLICY IF EXISTS orca_create ON public.putaway_bin_overrides;
CREATE POLICY orca_create ON public.putaway_bin_overrides FOR INSERT
  WITH CHECK (public.orca_putaway_allowed(warehouse_id)
    AND current_setting('app.orca_action',true)='putaway.update'
    AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF']));

DROP POLICY IF EXISTS orca_create_guard ON public.putaway_bin_overrides;
CREATE POLICY orca_create_guard ON public.putaway_bin_overrides AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.orca_putaway_allowed(warehouse_id)
    AND current_setting('app.orca_action',true)='putaway.update'
    AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF']));

COMMIT;
