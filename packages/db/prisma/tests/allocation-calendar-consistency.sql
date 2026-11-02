-- Run on a disposable fixture with the real worker login and an order_allocation
-- context. The caller supplies app.warehouse for an active fixture warehouse
-- with working days 1..7, 08:00-23:59, spare capacity and no blackouts.
DO $$
DECLARE warehouse uuid := nullif(current_setting('app.warehouse',true),'')::uuid;
  opened timestamptz; closed timestamptz; day date; old_action text;
BEGIN
  IF session_user <> 'orca_worker_app' OR warehouse IS NULL THEN
    RAISE EXCEPTION 'Restricted worker fixture context is required';
  END IF;
  SELECT (now() AT TIME ZONE w.time_zone)::date INTO day FROM public.warehouses w WHERE w.id=warehouse;
  SELECT (day + time '08:00') AT TIME ZONE w.time_zone,
    (day + time '07:59') AT TIME ZONE w.time_zone
    INTO opened, closed FROM public.warehouses w WHERE w.id=warehouse;
  IF public.orca_allocation_warehouse_eligible(warehouse, closed) THEN
    RAISE EXCEPTION 'Regression: planner accepted a warehouse before opening';
  END IF;
  IF NOT public.orca_allocation_warehouse_eligible(warehouse, opened) THEN
    RAISE EXCEPTION 'Warehouse should become eligible exactly at opening';
  END IF;
  IF public.orca_allocation_warehouse_eligible(warehouse, opened + interval '15 hours 59 minutes') THEN
    RAISE EXCEPTION 'Closing boundary must be exclusive';
  END IF;
  IF public.orca_allocation_warehouse_eligible(warehouse, NULL) THEN
    RAISE EXCEPTION 'Missing time must fail closed';
  END IF;
  old_action := current_setting('app.orca_action',true);
  PERFORM set_config('app.orca_action','outbox.read',true);
  IF public.orca_allocation_warehouse_eligible(warehouse, opened) THEN
    RAISE EXCEPTION 'Wrong worker action must fail closed';
  END IF;
  PERFORM set_config('app.orca_action',old_action,true);
  IF has_function_privilege('app_user','public.orca_allocation_warehouse_eligible(uuid,timestamptz)','EXECUTE') THEN
    RAISE EXCEPTION 'Calendar fix must not grant worker helper to API';
  END IF;
  RAISE NOTICE 'PASS: allocation calendar matches operating boundaries and preserves worker scope';
END $$;
