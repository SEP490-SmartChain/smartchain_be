-- Runs after sprint5-dispatch.sql in run-postgres.sh (same synthetic fixtures; sprint5 rolls back).
-- Migration 20261118040000: the carrier-reported booking fee is written once, only at confirmation
-- of an API-priced (dispatch snapshot v2) booking.
BEGIN;
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
VALUES('00005100-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());

SELECT orca_test_error($$INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,carrier_charged_fee_vnd,updated_at)
VALUES('00005110-0000-4000-8000-000000000009','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00005100-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,35000,'BOOKING_PENDING','s51-insert','INTENT',0,'{"test":true}','{"version":2,"sellerFeeVnd":"35000"}',35000,35000,41000,now())$$,'23514','Charged fee cannot be inserted with a new intent');

-- Legacy tariff snapshot (v1): a reported fee is never recorded.
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
VALUES('00005110-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00005100-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,35000,'BOOKING_PENDING','s51-legacy','INTENT',0,'{"test":true}','{"version":1,"sellerFeeVnd":"35000"}',35000,35000,now());
SELECT orca_test_error($$UPDATE shipments SET booking_state='CONFIRMED',tracking_number='S51-LEGACY',carrier_charged_fee_vnd=41000 WHERE id='00005110-0000-4000-8000-000000000001'$$,'23514','Legacy tariff booking cannot record a charged fee');
UPDATE shipments SET booking_state='FAILED',active=false WHERE id='00005110-0000-4000-8000-000000000001';

-- API-priced snapshot (v2).
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
VALUES('00005110-0000-4000-8000-000000000002','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00005100-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,35000,'BOOKING_PENDING','s51-api','INTENT',0,'{"test":true}','{"version":2,"sellerFeeVnd":"35000"}',35000,35000,now());
SELECT orca_test_error($$UPDATE shipments SET carrier_charged_fee_vnd=41000 WHERE id='00005110-0000-4000-8000-000000000002'$$,'23514','Charged fee requires a confirmed booking');
SELECT orca_test_error($$UPDATE shipments SET booking_state='CONFIRMED',tracking_number='S51-API',carrier_charged_fee_vnd=0 WHERE id='00005110-0000-4000-8000-000000000002'$$,'23514','Charged fee must be positive');
UPDATE shipments SET booking_state='CONFIRMED',tracking_number='S51-API',carrier_charged_fee_vnd=41000 WHERE id='00005110-0000-4000-8000-000000000002';
SELECT orca_test_assert((SELECT carrier_charged_fee_vnd=41000 AND seller_freight_snapshot_vnd=35000 FROM shipments WHERE id='00005110-0000-4000-8000-000000000002'),'Confirmation records the charged fee and keeps the frozen quote');
SELECT orca_test_error($$UPDATE shipments SET carrier_charged_fee_vnd=52000 WHERE id='00005110-0000-4000-8000-000000000002'$$,'23514','Recorded charged fee is immutable');
SELECT orca_test_error($$UPDATE shipments SET carrier_charged_fee_vnd=NULL WHERE id='00005110-0000-4000-8000-000000000002'$$,'23514','Recorded charged fee cannot be cleared');
ROLLBACK;
