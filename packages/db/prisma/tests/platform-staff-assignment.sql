-- Uses only the disposable fixture database populated by orca-invariants.sql.
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','PLATFORM',true), set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true), set_config('app.seller_user','',true), set_config('app.current_tenant','',true), set_config('app.orca_action','staff.update',true), set_config('app.is_platform_admin','',true);
INSERT INTO platform_user_warehouses(id, platform_user_id, warehouse_id, assigned_by, updated_at)
VALUES ('00000600-0000-4000-8000-000000000001','00000300-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000002','00000300-0000-0000-0000-000000000001',now());
SELECT orca_test_assert((SELECT count(*)=1 FROM platform_user_warehouses WHERE id='00000600-0000-4000-8000-000000000001'),'Admin assigns another platform staff without blanket admin');
INSERT INTO outbox_events(id,owner_scope,tenant_id,aggregate_type,aggregate_id,type,payload,updated_at)
VALUES ('00000600-0000-4000-8000-000000000002','PLATFORM',NULL,'platform_user','00000300-0000-0000-0000-000000000002','platform_user.warehouses_assigned','{"version":1}',now());

SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true);
SELECT orca_test_assert(public.orca_warehouse_allowed('00000400-0000-0000-0000-000000000002'),'Assigned staff can access the granted warehouse');
SELECT orca_test_error('INSERT INTO platform_user_warehouses(id,platform_user_id,warehouse_id,assigned_by,updated_at) VALUES(gen_random_uuid(),''00000300-0000-0000-0000-000000000002'',''00000400-0000-0000-0000-000000000001'',''00000300-0000-0000-0000-000000000002'',now())','42501','Staff cannot self assign');
WITH changed AS (UPDATE platform_user_warehouses SET revoked_at=now() WHERE id='00000600-0000-4000-8000-000000000001' RETURNING id)
SELECT orca_test_assert((SELECT count(*)=0 FROM changed),'Staff cannot revoke its own assignment');

SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true);
UPDATE platform_user_warehouses SET revoked_at=now() WHERE id='00000600-0000-4000-8000-000000000001';
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true);
SELECT orca_test_assert(NOT public.orca_warehouse_allowed('00000400-0000-0000-0000-000000000002'),'Revocation takes effect with the same identity context');
SELECT orca_test_assert((SELECT revoked_at IS NOT NULL FROM platform_user_warehouses WHERE id='00000600-0000-4000-8000-000000000001'),'Revoked assignment remains as history');

SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true), set_config('app.orca_action','staff.read',true);
SELECT orca_test_error('INSERT INTO platform_user_warehouses(id,platform_user_id,warehouse_id,assigned_by,updated_at) VALUES(gen_random_uuid(),''00000300-0000-0000-0000-000000000002'',''00000400-0000-0000-0000-000000000002'',''00000300-0000-0000-0000-000000000001'',now())','42501','Admin read action cannot assign warehouses');
RESET ROLE;
SELECT orca_test_assert((SELECT owner_scope='PLATFORM' AND tenant_id IS NULL FROM outbox_events WHERE id='00000600-0000-4000-8000-000000000002'),'Assignment audit has platform ownership without a fake seller');
ROLLBACK;
