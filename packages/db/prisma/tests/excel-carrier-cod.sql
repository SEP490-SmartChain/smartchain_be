-- Requires the synthetic shipping fixtures; all mutations are rolled back.
BEGIN;
INSERT INTO orders (id, tenant_id, external_order_code, source_channel, recipient_name, recipient_phone,
 recipient_address, to_province_code, to_ward_code, declared_value, cod_amount, total_amount,
 customer_shipping_fee, shipping_fee_payer, discount_amount, goods_paid_amount,
 shipping_charge_amount, shipping_paid_amount, excel_ship_policy, status, updated_at)
SELECT code, '00000100-0000-0000-0000-000000000001', ref, 'Excel', 'P4 Recipient', '0900000009',
 'Synthetic address', 'TEST', 'TEST', 200000, 200000, 200000, fee, payer::"ShippingFeePayer", 0, 0,
 charge, paid, mode, 'ALLOCATED', now()
FROM (VALUES
 ('00006200-0000-4000-8000-000000000001'::uuid,'P4-AUTO',0,'RECIPIENT',NULL::integer,NULL::integer,'CUSTOMER_CARRIER_QUOTE'),
 ('00006200-0000-4000-8000-000000000002'::uuid,'P4-SHOP',0,'SENDER',0,0,'SHOP_PAYS'),
 ('00006200-0000-4000-8000-000000000003'::uuid,'P4-FIXED',20000,'RECIPIENT',20000,0,'CUSTOMER_FIXED'),
 ('00006200-0000-4000-8000-000000000004'::uuid,'P4-LEGACY',10000,'RECIPIENT',20000,10000,NULL)
) AS cases(code,ref,fee,payer,charge,paid,mode);
SELECT orca_test_assert((SELECT count(*)=4 FROM orders WHERE external_order_code LIKE 'P4-%'), 'P4 stores three Excel modes and legacy prepaid ship');
SELECT orca_test_error($q$UPDATE orders SET shipping_paid_amount=0 WHERE external_order_code='P4-AUTO'$q$, '23514', 'P4 AUTO stores unknown freight as NULL');
SELECT orca_test_error($q$UPDATE orders SET excel_ship_policy=NULL WHERE external_order_code='P4-AUTO'$q$, '23514', 'P4 order policy immutable');

INSERT INTO fulfillment_orders (id,tenant_id,parent_order_id,warehouse_id,sequence_no,cod_amount,chargeable_weight_g,status,updated_at)
VALUES ('00006210-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00006200-0000-4000-8000-000000000001','00000400-0000-0000-0000-000000000001',1,120000,500,'PACKED',now());
INSERT INTO packing_records (id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
VALUES ('00006220-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00006210-0000-4000-8000-000000000001',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO tenant_settings (id,tenant_id,key,value,updated_at) VALUES
 (gen_random_uuid(),'00000100-0000-0000-0000-000000000001','HOLD_RISKY_COD','true',now()),
 (gen_random_uuid(),'00000100-0000-0000-0000-000000000001','HOLD_COD_MIN_AMOUNT','130000',now())
ON CONFLICT (tenant_id,key) DO UPDATE SET value=excluded.value,deleted_at=NULL;

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),
 set_config('app.job_id','00006220-0000-4000-8000-000000000001',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
 set_config('app.platform_user','',true),set_config('app.seller_user','',true),set_config('app.orca_action','shipment.create',true);
SELECT orca_test_error($q$INSERT INTO shipments (id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at) VALUES
 ('00006230-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00006210-0000-4000-8000-000000000001','00000400-0000-0000-0000-000000000001','00006220-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,20000,'BOOKING_PENDING','p4-old-worker','INTENT',120000,'{}','{"version":2}',20000,20000,now())$q$, '23514', 'P4 legacy worker cannot book AUTO goods-only COD');
INSERT INTO shipments (id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
VALUES ('00006230-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00006210-0000-4000-8000-000000000001','00000400-0000-0000-0000-000000000001','00006220-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,20000,'BOOKING_PENDING','p4-test-auto','INTENT',140000,'{}',
 jsonb_build_object('version',3,'autoCodFreeze',jsonb_build_object('goodsDueVnd','120000','quotedFeeVnd','20000','finalCodVnd','140000',
 'orderVersion',1,'packingVersion',1,'carrierAccountId','00001020-0000-0000-0000-000000000001','carrierId','00001000-0000-0000-0000-000000000001',
 'serviceId','00001010-0000-0000-0000-000000000001','quotedAt',clock_timestamp(),'expiresAt',clock_timestamp()+interval '5 minutes')),20000,20000,now());
SELECT set_config('app.orca_action','shipment.update',true);
SELECT orca_test_assert(NOT orca_dispatch_auto_cod_gate('00006230-0000-4000-8000-000000000001'), 'P4 COD exceeds threshold only after adding freight and needs approval');
SELECT orca_test_error($q$UPDATE shipments SET auto_cod_approved_at=now(),auto_cod_approved_by='00000200-0000-0000-0000-000000000001' WHERE id='00006230-0000-4000-8000-000000000001'$q$, '42501', 'P4 dispatch worker cannot approve its own COD');
SELECT set_config('app.job_id','00006220-0000-4000-8000-000000000002',true);
SELECT orca_test_assert(NOT orca_dispatch_auto_cod_gate('00006230-0000-4000-8000-000000000001'), 'P4 wrong packing job cannot act on another intent');
RESET SESSION AUTHORIZATION;
UPDATE orders SET status='PARTIALLY_DELIVERED' WHERE id='00006200-0000-4000-8000-000000000001';

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','TENANT',true),set_config('app.system_job','',true),set_config('app.job_id','',true),
 set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.orca_action','orders.update',true),
 set_config('app.seller_user','00000200-0000-0000-0000-000000000002',true);
SELECT orca_test_error($q$SELECT orca_confirm_dispatch_auto_cod('00006200-0000-4000-8000-000000000001','00006230-0000-4000-8000-000000000001')$q$, '42501', 'P4 Seller Staff cannot approve COD');
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true);
SELECT orca_test_assert(NOT orca_confirm_dispatch_auto_cod('00006200-0000-4000-8000-000000000002','00006230-0000-4000-8000-000000000001'), 'P4 consent is scoped to the order and shipment');
SELECT orca_test_assert(orca_confirm_dispatch_auto_cod('00006200-0000-4000-8000-000000000001','00006230-0000-4000-8000-000000000001'), 'P4 Seller Owner approves exact frozen intent');
RESET SESSION AUTHORIZATION;
SAVEPOINT changed_order;
UPDATE orders SET version=version+1 WHERE id='00006200-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION app_user;
SELECT orca_test_assert(NOT orca_confirm_dispatch_auto_cod('00006200-0000-4000-8000-000000000001','00006230-0000-4000-8000-000000000001'), 'P4 stale quoted terms cannot be approved after parent revision changes');
RESET SESSION AUTHORIZATION;
ROLLBACK TO SAVEPOINT changed_order;

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),
 set_config('app.job_id','00006220-0000-4000-8000-000000000001',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
 set_config('app.seller_user','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_assert(orca_dispatch_parent_ready('00006210-0000-4000-8000-000000000001'), 'P4 remaining parcel can dispatch after another parcel was delivered');
SELECT orca_test_assert(orca_dispatch_auto_cod_gate('00006230-0000-4000-8000-000000000001'), 'P4 authorized intent can proceed to REQUESTED');
RESET SESSION AUTHORIZATION;
SELECT orca_test_error($q$UPDATE shipments SET cod_amount_vnd=120000 WHERE id='00006230-0000-4000-8000-000000000001'$q$, '23514', 'P4 frozen shipment COD cannot be rewritten');
SELECT orca_test_assert((SELECT cod_amount=120000 FROM fulfillment_orders WHERE id='00006210-0000-4000-8000-000000000001'), 'P4 allocation COD remains merchandise only');
UPDATE shipments SET booking_state='CONFIRMED',tracking_number='P4-AUTO-SETTLEMENT',status='DELIVERED',carrier_charged_fee_vnd=22000
WHERE id='00006230-0000-4000-8000-000000000001';
UPDATE carriers SET code='GHN' WHERE id='00001000-0000-0000-0000-000000000001';
CREATE TEMP TABLE p4_batch (id uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON p4_batch TO app_user,orca_worker_app;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.system_job','',true),set_config('app.job_id','',true),
 set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
INSERT INTO p4_batch SELECT (orca_recon_create_batch('GHN','p4-auto.csv',repeat('8',64),1,10,100)->>'batchId')::uuid;
SELECT orca_recon_mark_file_ready((SELECT id FROM p4_batch));
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.platform_user','',true);
SELECT orca_test_assert((SELECT expected_cod_vnd='140000' AND expected_purchase_fee_vnd='22000' AND matches=1
 FROM orca_recon_lookup((SELECT id FROM p4_batch),ARRAY['P4-AUTO-SETTLEMENT'])), 'P4 settlement uses frozen buyer COD and actual carrier fee independently');
RESET SESSION AUTHORIZATION;
ROLLBACK;
