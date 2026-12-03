-- Run after migrations and bootstrap, including a principal created after replay.
BEGIN;
DO $$ DECLARE principal text; helper text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal AND (rolsuper OR rolbypassrls)) THEN
   RAISE EXCEPTION 'Application principal % bypasses RLS',principal;
  END IF;
  FOREACH helper IN ARRAY ARRAY[
   'public.orca_inventory_order_lot(uuid,uuid,uuid)',
   'public.orca_order_allocation(uuid)',
   'public.orca_order_backorder_reminder(uuid)',
   'public.orca_pick_billing_intent(uuid)',
   'public.orca_pick_wave_request_create(uuid,uuid,uuid,uuid,timestamptz,text)',
   'public.orca_pick_wave_request_status(uuid)',
   'public.orca_handover_display(uuid[])',
   'public.orca_count_warehouse_staff(uuid)',
   'public.orca_count_movement_valid(uuid,uuid,uuid,uuid,text,text,integer,integer)',
   'public.orca_packing_dispatch_holds(uuid[])',
   'public.orca_pick_native_barcode_allowed(uuid,text)',
   'public.orca_pick_native_barcode_allowed(uuid,text,text)'
  ] LOOP
   IF NOT has_function_privilege(principal,helper,'EXECUTE') THEN
    RAISE EXCEPTION 'Missing application grant: % / %',principal,helper;
   END IF;
   IF EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
    WHERE p.oid=helper::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE') THEN
    RAISE EXCEPTION 'Application helper is executable by PUBLIC: %',helper;
   END IF;
  END LOOP;
  FOREACH helper IN ARRAY ARRAY[
   'public.orca_allocation_events()',
   'public.orca_pick_wave_pending()',
   'public.orca_pick_wave_job(uuid)',
   'public.orca_pick_wave_finish(uuid,uuid,text)',
   'public.orca_pick_billing_relay()'
  ] LOOP
   IF has_function_privilege(principal,helper,'EXECUTE') THEN
    RAISE EXCEPTION 'Worker-only helper granted to API principal: % / %',principal,helper;
   END IF;
  END LOOP;
  EXECUTE format('SET LOCAL ROLE %I',principal);
  IF EXISTS(SELECT 1 FROM public.orca_inventory_order_lot(
   '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000002',
   '00000000-0000-0000-0000-000000000003')) THEN
   RAISE EXCEPTION 'Missing context exposed an order lot to %',principal;
  END IF;
  IF EXISTS(SELECT 1 FROM public.orca_count_warehouse_staff(
   '00000000-0000-0000-0000-000000000001')) THEN
   RAISE EXCEPTION 'Missing context exposed count staff to %',principal;
  END IF;
  IF EXISTS(SELECT 1 FROM public.orca_handover_display(
   ARRAY['00000000-0000-0000-0000-000000000001'::uuid])) THEN
   RAISE EXCEPTION 'Missing context exposed handover metadata to %',principal;
  END IF;
  IF public.orca_pick_native_barcode_allowed(
   '00000000-0000-0000-0000-000000000001'::uuid,
   'TEST-SKU',
   'TEST-LOT') THEN
   RAISE EXCEPTION 'Missing context allowed native pick barcode for %',principal;
  END IF;
  EXECUTE 'RESET ROLE';
 END LOOP;
 IF has_function_privilege('orca_worker_app','public.orca_count_warehouse_staff(uuid)','EXECUTE') THEN
  RAISE EXCEPTION 'Count staff directory granted to worker';
 END IF;
 IF NOT has_function_privilege('orca_worker_app',
  'public.orca_count_movement_valid(uuid,uuid,uuid,uuid,text,text,integer,integer)','EXECUTE') THEN
  RAISE EXCEPTION 'Worker cannot evaluate the shared count movement policy';
 END IF;
 IF has_table_privilege('orca_worker_app','public.cycle_counts','INSERT')
  OR has_table_privilege('orca_worker_app','public.cycle_count_operations','INSERT') THEN
  RAISE EXCEPTION 'Count write authority granted to worker';
 END IF;
 SET LOCAL ROLE orca_worker_app;
 IF EXISTS(SELECT 1 FROM public.inventory_transactions) THEN
  RAISE EXCEPTION 'Unscoped worker can read inventory movements';
 END IF;
 RESET ROLE;
 RAISE NOTICE 'PASS: allocation and count application grants preserve context and worker boundaries';
END $$;
ROLLBACK;
