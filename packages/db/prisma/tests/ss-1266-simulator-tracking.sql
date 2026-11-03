-- Synthetic fixtures only; SS-1266 simulator callbacks share the carrier receipt admission path.
BEGIN;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','CARRIER_WEBHOOK',true),set_config('app.orca_action','carrier_webhook.create',true),
 set_config('app.carrier_code','VIETTEL_POST',true),set_config('app.carrier_event_ref',repeat('a',64),true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
INSERT INTO carrier_webhook_receipts(id,carrier_code,dedupe_key,tracking_number,client_reference,raw_code,event_time,mapping_kind,mapped_status,payload_hash)
 VALUES(gen_random_uuid(),'VIETTEL_POST',repeat('a',64),'VIETTEL_POST-0123456789abcdef0123','pkg-1','DELIVERED',now(),'STATUS','DELIVERED',repeat('b',64));
SELECT orca_test_assert((SELECT count(*)=1 FROM carrier_webhook_receipts WHERE carrier_code='VIETTEL_POST'),'SS-1266 simulator a Viettel Post simulator callback is admitted');
SELECT set_config('app.carrier_code','MOCK',true);
SELECT orca_test_error($q$INSERT INTO carrier_webhook_receipts(id,carrier_code,dedupe_key,tracking_number,raw_code,event_time,mapping_kind,mapped_status,payload_hash)
 VALUES(gen_random_uuid(),'MOCK',repeat('a',64),'X-1','DELIVERED',now(),'STATUS','DELIVERED',repeat('b',64))$q$,'23514','SS-1266 simulator unknown carrier codes stay rejected');
RESET SESSION AUTHORIZATION;
ROLLBACK;
