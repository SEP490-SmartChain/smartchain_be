-- Synthetic fixtures only; run after ss-1318-sepay-webhook.sql in the disposable SQL runner.
BEGIN;
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006300-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at,last_event_at)
 VALUES('00006310-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006300-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'IN_TRANSIT','TRACK-S6-C','s6-cancel','CONFIRMED',0,'{"test":true}','{"test":true}',19000,25000,now(),'2026-10-17T01:00:00Z');
INSERT INTO billable_events(id,tenant_id,fee_type,ref_type,ref_id,component_key,event_at,tariff_version_ref,freight_tariff_version_id,quantity,unit,unit_price_vnd,amount_vnd,calculation_snapshot)
 VALUES('00006320-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','FREIGHT','PACKING_RECORD','00006300-0000-4000-8000-000000000001','outbound-freight',now(),
  '00000913-0000-0000-0000-000000000001','00000913-0000-0000-0000-000000000001',1,'PARCEL',30000,30000,'{}');

-- UC-101 operator request: only Ops Dispatcher/Admin in warehouse scope, only before handover.
UPDATE fulfillment_orders SET status='LABEL_CREATED' WHERE id='00001050-0000-0000-0000-000000000002';
UPDATE shipments SET status='PICKED_UP' WHERE id='00006310-0000-4000-8000-000000000001';
GRANT EXECUTE ON FUNCTION orca_request_waybill_cancel(uuid) TO app_user;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006310-0000-4000-8000-000000000001')$q$,'23514','SS-1315 a handed-over parcel cannot be cancelled');
RESET SESSION AUTHORIZATION;
UPDATE shipments SET status='LABEL_CREATED' WHERE id='00006310-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000003',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006310-0000-4000-8000-000000000001')$q$,'42501','SS-1315 a warehouse manager cannot request waybill cancellation');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),set_config('app.orca_action','shipment.read',true);
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006310-0000-4000-8000-000000000001')$q$,'42501','SS-1315 cancellation requires the shipment.update action');
SELECT set_config('app.orca_action','shipment.update',true);
SELECT orca_test_assert(orca_request_waybill_cancel('00006310-0000-4000-8000-000000000001')='REQUESTED','SS-1315 assigned Ops Dispatcher requests cancellation before handover');
SELECT orca_test_assert(orca_request_waybill_cancel('00006310-0000-4000-8000-000000000001')='ALREADY_REQUESTED','SS-1315 a repeated cancellation request is idempotent');
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel(gen_random_uuid())$q$,'P0002','SS-1315 an unknown shipment is reported as not found');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT booking_state::text='CANCEL_REQUESTED' AND active FROM shipments WHERE id='00006310-0000-4000-8000-000000000001'),'SS-1315 the request only records intent; the booking stays active');
UPDATE shipments SET booking_state='CANCEL_UNKNOWN',next_attempt_at=now()+interval '1 hour' WHERE id='00006310-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_assert(orca_request_waybill_cancel('00006310-0000-4000-8000-000000000001')='RETRY_SCHEDULED','SS-1315 Admin can re-check an uncertain cancellation');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT next_attempt_at<=now() FROM shipments WHERE id='00006310-0000-4000-8000-000000000001'),'SS-1315 re-check schedules the worker immediately');
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),set_config('app.job_id','00006300-0000-4000-8000-000000000001',true),
 set_config('app.orca_action','shipment.update',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true);
SELECT orca_test_error($q$SELECT orca_dispatch_void_freight('00006310-0000-4000-8000-000000000001')$q$,'42501','SS-1315 freight is not voided before the waybill is CANCELLED');
RESET SESSION AUTHORIZATION;

UPDATE shipments SET booking_state='CANCELLED',status='CANCELLED',active=false,cancelled_at=now() WHERE id='00006310-0000-4000-8000-000000000001';

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),set_config('app.job_id','00006300-0000-4000-8000-000000000001',true),
 set_config('app.orca_action','shipment.update',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true);
SELECT orca_test_assert(orca_dispatch_void_freight('00006310-0000-4000-8000-000000000001')='VOIDED','SS-1315 cancelled waybill voids its freight fee');
SELECT orca_test_assert(orca_dispatch_void_freight('00006310-0000-4000-8000-000000000001')='ALREADY_VOIDED','SS-1315 repeating the cancellation voids the fee only once');
SELECT set_config('app.job_id','somebody-else',true);
SELECT orca_test_error($q$SELECT orca_dispatch_void_freight('00006310-0000-4000-8000-000000000001')$q$,'42501','SS-1315 freight void rejects another job context');
SELECT orca_test_error($q$INSERT INTO freight_fee_reversals(id,tenant_id,billable_event_id,shipment_id,amount_vnd,reason) VALUES(gen_random_uuid(),'00000100-0000-0000-0000-000000000001','00006320-0000-4000-8000-000000000001','00006310-0000-4000-8000-000000000001',1,'x')$q$,'42501','SS-1315 the worker cannot write reversals directly');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=1 AND bool_and(amount_vnd=30000 AND reason='WAYBILL_CANCELLED') FROM freight_fee_reversals WHERE shipment_id='00006310-0000-4000-8000-000000000001'),'SS-1315 exactly one reversal of the full frozen freight amount');
SELECT orca_test_assert((SELECT amount_vnd=30000 FROM billable_events WHERE id='00006320-0000-4000-8000-000000000001'),'SS-1315 the original billable event is untouched');
SELECT orca_test_error($q$UPDATE freight_fee_reversals SET amount_vnd=0$q$,'23514','SS-1315 reversals are append-only');
ROLLBACK;
