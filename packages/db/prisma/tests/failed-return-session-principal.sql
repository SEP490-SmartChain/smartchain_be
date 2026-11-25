-- The actual lifecycle trigger must authorize the authenticated worker even when
-- SECURITY DEFINER code runs under a database owner other than postgres.
BEGIN;
CREATE ROLE orca_return_trigger_test_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT orca_return_trigger_test_owner TO orca_worker_app;
CREATE TEMP TABLE return_orders (LIKE public.return_orders INCLUDING DEFAULTS);
CREATE TRIGGER failed_return_principal BEFORE INSERT ON pg_temp.return_orders
 FOR EACH ROW EXECUTE FUNCTION public.orca_p3_lifecycle_guard();
GRANT INSERT, SELECT ON pg_temp.return_orders TO orca_return_trigger_test_owner;
SET SESSION AUTHORIZATION orca_worker_app;
SET ROLE orca_return_trigger_test_owner;
SELECT set_config('app.actor_scope','SYSTEM',true),
 set_config('app.system_job','returns_ingest',true),
 set_config('app.orca_action','returns.create',true),
 set_config('app.platform_user','',true),set_config('app.seller_user','',true);
INSERT INTO pg_temp.return_orders(id,tenant_id,fulfillment_order_id,origin_warehouse_id,
 return_kind,status,requested_at,external_return_ref,reason,updated_at)
 VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
 'FAILED_DELIVERY','IN_TRANSIT',now(),'synthetic-principal','Synthetic failed return',now());
DO $$ BEGIN
 IF (SELECT count(*) FROM pg_temp.return_orders)<>1 THEN
  RAISE EXCEPTION 'Scoped worker could not create expected failed return';
 END IF;
END $$;
SELECT set_config('app.system_job','unrelated_job',true);
DO $$ BEGIN
 BEGIN
  INSERT INTO pg_temp.return_orders(id,tenant_id,fulfillment_order_id,origin_warehouse_id,
   return_kind,status,requested_at,external_return_ref,reason,updated_at)
   VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
   'FAILED_DELIVERY','IN_TRANSIT',now(),'synthetic-foreign-job','Synthetic denied return',now());
  RAISE EXCEPTION 'An unrelated worker job created a failed return';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
 RAISE NOTICE 'PASS: failed returns use the session worker principal, independent of function owner, and reject other jobs';
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
ROLLBACK;
