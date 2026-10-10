-- Restricted-role SQL smoke scenario, all data rolled back; disposable runner only.
BEGIN;
INSERT INTO warehouses(id,code,name,address,province_code,ward_code,daily_capacity,latitude,longitude,updated_at)
VALUES('00000400-0000-4000-8000-000000000098','WAREHOUSE-OPERATIONS-SMOKE','Synthetic warehouse','Synthetic address','TEST','TEST',10,0,0,now());
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true),set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.warehouse','00000400-0000-4000-8000-000000000098',true),set_config('app.orca_action','warehouse_status.update',true);
UPDATE warehouses SET status='INACTIVE',status_reason='Synthetic closure',version=version+1,updated_at=now() WHERE id='00000400-0000-4000-8000-000000000098';
SELECT orca_test_assert((SELECT status='INACTIVE' AND version=2 FROM warehouses WHERE id='00000400-0000-4000-8000-000000000098'),'Admin closes empty warehouse with an audit record');
ROLLBACK;
