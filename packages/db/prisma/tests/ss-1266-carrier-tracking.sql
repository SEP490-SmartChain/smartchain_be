-- Synthetic fixtures only; run after shipping-and-provenance.sql in the disposable SQL runner.
BEGIN;
UPDATE carriers SET code='GHN' WHERE id='00001000-0000-0000-0000-000000000001';
UPDATE orders SET status='IN_TRANSIT' WHERE id='00001030-0000-0000-0000-000000000001';
UPDATE shipments SET tracking_number='TRACK-S6-A',booking_state='CONFIRMED',status='IN_TRANSIT',last_event_at='2026-10-17T01:00:00Z'
 WHERE id='00001100-0000-0000-0000-000000000002';
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006000-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at,last_event_at)
 VALUES('00006010-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006000-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'IN_TRANSIT','TRACK-S6-B','s6-synthetic','CONFIRMED',0,'{"test":true}','{"test":true}',19000,25000,now(),'2026-10-17T01:00:00Z');

-- Exercise the actual API role and restrictive receipt policies, not a mocked repository.
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','CARRIER_WEBHOOK',true),set_config('app.orca_action','carrier_webhook.create',true),
 set_config('app.carrier_code','GHN',true),set_config('app.carrier_event_ref',repeat('a',64),true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
INSERT INTO carrier_webhook_receipts(id,carrier_code,dedupe_key,tracking_number,raw_code,event_time,mapping_kind,mapped_status,payload_hash,normalized_details)
 VALUES('00006020-0000-4000-8000-000000000001','GHN',repeat('a',64),'TRACK-S6-A','delivered','2026-10-17T02:00:00Z','STATUS','DELIVERED',repeat('a',64),'{"reasonCode":"DELIVERY_CONFIRMED","attempt":2,"weightGram":800,"hub":{"code":"DEMO-H1","name":"Synthetic hub"},"courier":{"code":"COURIER-1","name":"Synthetic courier","phoneMasked":"09xx***123","vehiclePlate":"59X1-123.45"}}');
INSERT INTO carrier_webhook_receipts(id,carrier_code,dedupe_key,tracking_number,raw_code,event_time,mapping_kind,mapped_status,payload_hash)
 VALUES(gen_random_uuid(),'GHN',repeat('a',64),'TRACK-S6-A','delivered','2026-10-17T02:00:00Z','STATUS','DELIVERED',repeat('a',64)) ON CONFLICT DO NOTHING;
SELECT orca_test_assert((SELECT count(*)=1 FROM carrier_webhook_receipts),'SS-1266 admission retry creates one durable receipt');
SELECT orca_test_error($q$INSERT INTO carrier_webhook_receipts(id,carrier_code,dedupe_key,tracking_number,raw_code,event_time,mapping_kind,mapped_status,payload_hash)
 VALUES(gen_random_uuid(),'GHTK',repeat('a',64),'OTHER','5',now(),'STATUS','DELIVERED',repeat('a',64))$q$,'42501','SS-1266 admission cannot impersonate another carrier');
SELECT orca_test_error($q$SELECT orca_tracking_apply_event('00006020-0000-4000-8000-000000000001','00001100-0000-0000-0000-000000000002','IN_TRANSIT',true,NULL,'[]')$q$,'42501','SS-1266 API role cannot invoke worker write function');
RESET SESSION AUTHORIZATION;

CREATE FUNCTION pg_temp.tmp_events(receipt uuid,shipment uuid,fulfillment uuid,dedupe text,previous text,next text) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_array(jsonb_build_object('eventId',gen_random_uuid(),'eventType','shipment.status_changed','schemaVersion',1,'ownerScope','TENANT',
  'tenantId','00000100-0000-0000-0000-000000000001','warehouseId','00000400-0000-0000-0000-000000000001',
  'payload',jsonb_build_object('shipmentId',shipment,'fulfillmentOrderId',fulfillment,'orderId','00001030-0000-0000-0000-000000000001',
   'externalEventId',dedupe,'previousStatus',previous,'status',next,'correlationId',receipt)))
$$;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','tracking_ingest',true),
 set_config('app.orca_action','shipment.update',true),set_config('app.job_id','00006020-0000-4000-8000-000000000001',true);
SELECT orca_test_assert(orca_tracking_apply_event('00006020-0000-4000-8000-000000000001','00001100-0000-0000-0000-000000000002','IN_TRANSIT',true,NULL,
 pg_temp.tmp_events('00006020-0000-4000-8000-000000000001','00001100-0000-0000-0000-000000000002','00001050-0000-0000-0000-000000000001',repeat('a',64),'IN_TRANSIT','DELIVERED'))='APPLIED','SS-1266 worker applies delivered child');
SELECT orca_test_assert(orca_tracking_apply_event('00006020-0000-4000-8000-000000000001','00001100-0000-0000-0000-000000000002','DELIVERED',false,'SAME_STATUS','[]')='DUPLICATE','SS-1266 replay does not create another business effect');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT reason_code='DELIVERY_CONFIRMED' AND hub_code='DEMO-H1' AND attempt_no=2 AND weight_gram=800 AND courier_ref IS NOT NULL FROM tracking_events WHERE shipment_id='00001100-0000-0000-0000-000000000002'),'Delivery v2 details survive the atomic tracking write');
SELECT orca_test_assert((SELECT count(*)=1 FROM carrier_couriers WHERE external_code='COURIER-1'),'Courier upsert stays idempotent on replay');
SELECT orca_test_error($q$INSERT INTO carrier_couriers(carrier_id,external_code,display_name,phone_masked,vehicle_plate) VALUES('00001000-0000-0000-0000-000000000001','BAD-PHONE','Synthetic','0900000000','TEST')$q$,'23514','Courier registry refuses unmasked phone numbers');
SELECT orca_test_assert((SELECT status='PARTIALLY_DELIVERED' FROM orders WHERE id='00001030-0000-0000-0000-000000000001'),'SS-1266 first delivered child does not complete the parent');
SELECT orca_test_assert((SELECT count(*)=1 FROM tracking_events WHERE shipment_id='00001100-0000-0000-0000-000000000002'),'SS-1266 duplicate receipt writes exactly one tracking event');

INSERT INTO carrier_webhook_receipts(id,carrier_code,dedupe_key,tracking_number,raw_code,event_time,mapping_kind,mapped_status,payload_hash) VALUES
 ('00006020-0000-4000-8000-000000000002','GHN',repeat('b',64),'TRACK-S6-B','delivered','2026-10-17T02:00:00Z','STATUS','DELIVERED',repeat('b',64)),
 ('00006020-0000-4000-8000-000000000003','GHN',repeat('c',64),'TRACK-S6-B','lost','2026-10-17T03:00:00Z','UNMAPPED',NULL,repeat('c',64)),
 ('00006020-0000-4000-8000-000000000004','GHN',repeat('d',64),'TRACK-S6-B','transporting','2026-10-17T00:00:00Z','STATUS','IN_TRANSIT',repeat('d',64));
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.orca_action','shipment.update',true),set_config('app.job_id','00006020-0000-4000-8000-000000000004',true);
-- A decision made before a concurrent checkpoint advance must be rejected in SQL.
SELECT orca_test_assert(orca_tracking_apply_event('00006020-0000-4000-8000-000000000004','00006010-0000-4000-8000-000000000001','IN_TRANSIT',true,NULL,'[]')='CONFLICT','SS-1266 locked checkpoint rejects stale worker decision');
SELECT set_config('app.job_id','00006020-0000-4000-8000-000000000002',true);
SELECT orca_test_assert(orca_tracking_apply_event('00006020-0000-4000-8000-000000000002','00006010-0000-4000-8000-000000000001','IN_TRANSIT',true,NULL,
 pg_temp.tmp_events('00006020-0000-4000-8000-000000000002','00006010-0000-4000-8000-000000000001','00001050-0000-0000-0000-000000000002',repeat('b',64),'IN_TRANSIT','DELIVERED'))='APPLIED','SS-1266 second delivered child applies');
SELECT set_config('app.job_id','00006020-0000-4000-8000-000000000003',true);
SELECT orca_test_assert(orca_tracking_apply_event('00006020-0000-4000-8000-000000000003','00006010-0000-4000-8000-000000000001','DELIVERED',false,'UNMAPPED','[]')='RECORDED','SS-1266 unknown carrier status preserves evidence');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT status='DELIVERED' FROM orders WHERE id='00001030-0000-0000-0000-000000000001'),'SS-1266 all delivered children complete the parent');
SELECT orca_test_assert((SELECT count(*)=2 FROM order_status_history WHERE order_id='00001030-0000-0000-0000-000000000001' AND actor_scope='SYSTEM'),'SS-1266 aggregate transitions retain system audit evidence');
SELECT orca_test_assert((SELECT count(*)=1 FROM operational_exceptions WHERE aggregate_id='00006020-0000-4000-8000-000000000003' AND reason_code='TRACKING.UNMAPPED_STATUS'),'SS-1266 unmapped status creates one operational exception');
SELECT orca_test_assert((SELECT count(*)=2 FROM outbox_events WHERE aggregate_type='shipment' AND type='shipment.status_changed' AND aggregate_id IN ('00001100-0000-0000-0000-000000000002','00006010-0000-4000-8000-000000000001')),'SS-1266 shipment mutations and outbound events commit once together');
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','TENANT',true),set_config('app.orca_action','shipment.read',true),
 set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
 set_config('app.platform_user','',true),set_config('app.system_job','',true),set_config('app.job_id','',true),set_config('app.warehouse','',true);
SELECT orca_test_assert((SELECT count(*)=3 FROM tracking_events WHERE shipment_id IN ('00001100-0000-0000-0000-000000000002','00006010-0000-4000-8000-000000000001')),'SS-1266 timeline allows the shipment-owning seller');
SELECT orca_test_assert((SELECT count(*)=1 FROM carrier_couriers),'Shipment owner sees the referenced masked courier');
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000003',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM tracking_events),'SS-1266 another seller cannot read the shipment timeline');
SELECT orca_test_assert((SELECT count(*)=0 FROM carrier_couriers),'Another seller cannot enumerate courier details');
SELECT set_config('app.actor_scope','',true),set_config('app.orca_action','',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM tracking_events),'SS-1266 missing scope/action denies timeline reads');
RESET SESSION AUTHORIZATION;
-- V2 incident evidence is idempotent, does not invent a terminal status, and suppresses stale incidents.
INSERT INTO carrier_webhook_receipts(id,carrier_code,dedupe_key,tracking_number,raw_code,event_time,mapping_kind,mapped_status,payload_hash,normalized_details) VALUES
 ('00006020-0000-4000-8000-000000000010','GHN',repeat('1',64),'TRACK-S6-B','LOST','2026-10-17T04:00:00Z','UNMAPPED',NULL,repeat('1',64),'{"reasonCode":"PARCEL_LOST"}'),
 ('00006020-0000-4000-8000-000000000011','GHN',repeat('2',64),'TRACK-S6-B','LOST','2026-10-17T00:00:00Z','UNMAPPED',NULL,repeat('2',64),'{}');
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','tracking_ingest',true),set_config('app.orca_action','shipment.update',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.job_id','00006020-0000-4000-8000-000000000010',true);
SELECT orca_test_assert(orca_tracking_apply_event('00006020-0000-4000-8000-000000000010','00006010-0000-4000-8000-000000000001','DELIVERED',false,'UNMAPPED','[]')='RECORDED','V2 loss preserves evidence without changing the standard status');
SELECT orca_test_assert(orca_tracking_apply_event('00006020-0000-4000-8000-000000000010','00006010-0000-4000-8000-000000000001','DELIVERED',false,'UNMAPPED','[]')='DUPLICATE','V2 loss replay remains idempotent');
SELECT set_config('app.job_id','00006020-0000-4000-8000-000000000011',true);
SELECT orca_test_assert(orca_tracking_apply_event('00006020-0000-4000-8000-000000000011','00006010-0000-4000-8000-000000000001','DELIVERED',false,'STALE_EVENT','[]')='RECORDED','Stale V2 loss retains timeline evidence');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=1 FROM operational_exceptions WHERE aggregate_id='00006020-0000-4000-8000-000000000010' AND reason_code='DELIVERY.LOST'),'V2 loss creates exactly one operational case');
SELECT orca_test_assert((SELECT count(*)=0 FROM operational_exceptions WHERE aggregate_id='00006020-0000-4000-8000-000000000011'),'Stale loss does not create a new incident');
SELECT orca_test_assert((SELECT status='DELIVERED' FROM shipments WHERE id='00006010-0000-4000-8000-000000000001'),'Loss evidence does not invent a new standard state');
ROLLBACK;
