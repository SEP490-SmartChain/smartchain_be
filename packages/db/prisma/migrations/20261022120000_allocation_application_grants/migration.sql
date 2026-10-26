BEGIN;
-- Both restricted API principals use the same context-checked application helpers.
-- Worker-only queue/relay functions deliberately retain their existing grants.
DO $$ DECLARE principal text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_inventory_order_lot(uuid,uuid,uuid),public.orca_order_allocation(uuid),public.orca_order_backorder_reminder(uuid),public.orca_pick_billing_intent(uuid),public.orca_pick_wave_request_create(uuid,uuid,uuid,uuid,timestamptz,text),public.orca_pick_wave_request_status(uuid) TO %I',principal);
  END IF;
 END LOOP;
END $$;
COMMIT;
