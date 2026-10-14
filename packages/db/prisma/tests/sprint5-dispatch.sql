-- Runs only after synthetic invariants/shipping fixtures in run-postgres.sh.
BEGIN;
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
VALUES('00005000-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),set_config('app.job_id','00005000-0000-4000-8000-000000000001',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.platform_user','',true),set_config('app.seller_user','',true),set_config('app.orca_action','shipment.create',true);
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
VALUES('00005010-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00005000-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'BOOKING_PENDING','s5-synthetic','INTENT',0,'{"test":true}','{"test":true}',19000,25000,now());
SELECT orca_test_assert((SELECT count(*)=1 FROM shipments WHERE id='00005010-0000-4000-8000-000000000001'),'S5 worker inserts packing-bound durable intent');
SELECT orca_test_assert((SELECT count(*)=2 FROM orca_dispatch_order_amounts()),'S5 monetary evidence limited to current package parent');
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM shipments WHERE id='00005010-0000-4000-8000-000000000001'),'S5 worker wrong seller has no shipment access');
SELECT orca_test_assert((SELECT count(*)=0 FROM orca_dispatch_order_amounts()),'S5 monetary evidence rejects wrong seller');
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.orca_action','shipment.update',true);
UPDATE shipments SET lease_token='00005020-0000-4000-8000-000000000001',lease_until=now()+interval '60 seconds',version=version+1 WHERE id='00005010-0000-4000-8000-000000000001' AND version=1;
SELECT orca_test_assert((SELECT version=2 FROM shipments WHERE id='00005010-0000-4000-8000-000000000001'),'S5 CAS acquires one lease');
UPDATE shipments SET version=version+1 WHERE id='00005010-0000-4000-8000-000000000001' AND version=1;
SELECT orca_test_assert((SELECT version=2 FROM shipments WHERE id='00005010-0000-4000-8000-000000000001'),'S5 stale revision cannot acquire second lease');
UPDATE shipments SET booking_state='UNKNOWN' WHERE id='00005010-0000-4000-8000-000000000001';
SELECT orca_test_error('UPDATE shipments SET active=false WHERE id=''00005010-0000-4000-8000-000000000001''','23514','S5 uncertainty keeps active slot');
SELECT orca_test_error('UPDATE fulfillment_orders SET cod_amount=10 WHERE id=''00001050-0000-0000-0000-000000000002''','42501','S5 worker cannot alter allocation COD');
SELECT set_config('app.job_id','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.read',true);
SELECT orca_test_assert((SELECT count(*)=1 FROM shipments WHERE id='00005010-0000-4000-8000-000000000001'),'S5 discovery recovers durable UNKNOWN');
SELECT set_config('app.orca_action','shipment.update',true);
UPDATE shipments SET booking_state='FAILED',active=false WHERE id='00005010-0000-4000-8000-000000000001';
RESET SESSION AUTHORIZATION;
SELECT set_config('app.system_job','',true),set_config('app.actor_scope','',true);
SELECT orca_test_error('UPDATE shipments SET cod_amount_vnd=1 WHERE id=''00005010-0000-4000-8000-000000000001''','23514','S5 COD snapshot immutable even for table owner');
SELECT orca_test_error('UPDATE shipments SET shipping_fee=1 WHERE id=''00005010-0000-4000-8000-000000000001''','23514','S5 purchase fee snapshot immutable');
SELECT orca_test_error('UPDATE packing_records SET actual_weight_g=600 WHERE id=''00005000-0000-4000-8000-000000000001''','23514','S5 packed measurement cannot change after intent');
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),set_config('app.job_id','00005000-0000-4000-8000-000000000001',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.orca_action','shipment.read',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM shipments WHERE id='00005010-0000-4000-8000-000000000001'),'S5 API principal cannot impersonate worker');
RESET SESSION AUTHORIZATION;
ROLLBACK;
