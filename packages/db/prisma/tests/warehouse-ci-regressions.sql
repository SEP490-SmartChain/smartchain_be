-- Run on the disposable CI-role database after migrations and RLS bootstrap.
BEGIN;
SELECT orca_test_assert(current_setting('app.actor_scope',true) IS NULL,
  'Owner fixture connection starts without actor context');
INSERT INTO warehouses(id,code,name,address,province_code,ward_code,daily_capacity,latitude,longitude,updated_at)
VALUES('00000400-0000-4000-8000-000000000097','WAREHOUSE-CI-SMOKE','Synthetic warehouse','Synthetic address','TEST','TEST',10,0,0,now());
DELETE FROM warehouses WHERE id='00000400-0000-4000-8000-000000000097';
SELECT orca_test_assert(NOT EXISTS(SELECT 1 FROM warehouses WHERE id='00000400-0000-4000-8000-000000000097'),
  'Owner can clean fixtures without actor context');
ROLLBACK;

BEGIN;
DO $$ DECLARE helper text; app_role text; BEGIN
 FOREACH helper IN ARRAY ARRAY['orca_manager_assignment(uuid)','orca_stock_storage_eligible(uuid)','orca_warehouse_outstanding(uuid)','orca_product_outstanding(uuid)','orca_warehouse_calendar(uuid,timestamp with time zone)','orca_asn_intake_available(uuid,timestamp with time zone)'] LOOP
  FOREACH app_role IN ARRAY ARRAY['app_user','smartchain_app'] LOOP
   PERFORM orca_test_assert(has_function_privilege(app_role,helper,'EXECUTE'),app_role||' can execute scoped helper '||helper);
  END LOOP;
  PERFORM orca_test_assert(NOT EXISTS(SELECT 1 FROM pg_proc p,
    LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
    WHERE p.oid=helper::regprocedure AND acl.grantee=0 AND acl.privilege_type='EXECUTE'),
    'PUBLIC cannot execute scoped helper '||helper);
 END LOOP;
 FOREACH app_role IN ARRAY ARRAY['app_user','smartchain_app'] LOOP
  PERFORM orca_test_assert(NOT has_function_privilege(app_role,'orca_warehouse_calendar_facts(uuid,timestamp with time zone)','EXECUTE'),
   app_role||' cannot execute private calendar aggregate');
 END LOOP;
END $$;
INSERT INTO warehouses(id,code,name,address,province_code,ward_code,daily_capacity,latitude,longitude,updated_at)
VALUES('00000400-0000-4000-8000-000000000097','WAREHOUSE-CI-SMOKE','Synthetic warehouse','Synthetic address','TEST','TEST',10,0,0,now());
SET LOCAL ROLE smartchain_app;
SELECT orca_test_assert(orca_warehouse_calendar('00000400-0000-4000-8000-000000000097',now()) IS NULL,
  'Unscoped application role cannot read calendar facts');
SELECT orca_test_assert(NOT orca_asn_intake_available('00000400-0000-4000-8000-000000000097',now()),
  'Unscoped application role cannot claim ASN calendar eligibility');
SELECT orca_test_assert((SELECT count(*) FROM warehouses)=0,'Unscoped application role cannot see warehouses');
DELETE FROM warehouses WHERE id='00000400-0000-4000-8000-000000000097';
SELECT orca_test_assert(NOT coalesce(orca_manager_assignment('00000400-0000-4000-8000-000000000097'),false),
  'Unscoped application role cannot claim Manager assignment');
SELECT orca_test_assert(NOT orca_stock_storage_eligible('00000700-0000-0000-0000-000000000001'),
  'Unscoped application role cannot expose stock eligibility');
SELECT orca_test_error('SELECT * FROM orca_warehouse_outstanding(''00000400-0000-4000-8000-000000000097'')','42501',
  'Unscoped application role cannot read operational totals');
RESET ROLE;
SELECT orca_test_assert(EXISTS(SELECT 1 FROM warehouses WHERE id='00000400-0000-4000-8000-000000000097'),
  'Unscoped application role cannot delete warehouses');
SELECT set_config('app.actor_scope','PLATFORM',true);
SELECT orca_test_error('DELETE FROM warehouses WHERE id=''00000400-0000-4000-8000-000000000097''','42501',
  'Human action cannot hard-delete warehouse history even with owner connection');
SELECT set_config('app.actor_scope','TENANT',true);
SELECT orca_test_error('DELETE FROM warehouses WHERE id=''00000400-0000-4000-8000-000000000097''','42501',
  'Seller action cannot hard-delete warehouse history');
ROLLBACK;
