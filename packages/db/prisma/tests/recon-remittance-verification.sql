-- Synthetic fixtures only; SS-1288 carrier settlement batches (object-storage streaming). Run after ss-1315-waybill-cancel.sql.
BEGIN;
UPDATE carriers SET code='GHN' WHERE id='00001000-0000-0000-0000-000000000001';
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006400-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
 VALUES('00006410-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006400-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'DELIVERED','TRACK-RC-1','s6-recon','CONFIRMED',230000,'{"test":true}','{"version":2}',19000,25000,now());
UPDATE shipments SET carrier_charged_fee_vnd=22000 WHERE id='00006410-0000-4000-8000-000000000001';
INSERT INTO return_orders (id,tenant_id,fulfillment_order_id,origin_warehouse_id,return_kind,status,requested_at,authorized_by_platform_user_id,reverse_parcel,reason,pickup_address,updated_at)
 VALUES ('00006420-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic return','{"line1":"Synthetic address"}',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at,direction,return_order_id)
 SELECT '00006410-0000-4000-8000-000000000002',tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,500,14000,'LABEL_CREATED','TRACK-RC-RETURN','orca-r-00006420-0000-4000-8000-000000000001','CONFIRMED',0,rating_snapshot,dispatch_snapshot,14000,15000,now(),'RETURN','00006420-0000-4000-8000-000000000001'
 FROM shipments WHERE id='00006410-0000-4000-8000-000000000001';
CREATE TEMP TABLE tmp_funding(name text PRIMARY KEY,id uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON tmp_funding TO app_user,orca_worker_app;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
INSERT INTO tmp_funding SELECT 'batch',(orca_recon_create_batch('GHN','funding.csv',repeat('c',64),1,10,100)->>'batchId')::uuid;
INSERT INTO tmp_funding SELECT 'other',(orca_recon_create_batch('GHN','other.csv',repeat('d',64),1,10,100)->>'batchId')::uuid;
SELECT orca_recon_mark_file_ready((SELECT id FROM tmp_funding WHERE name='batch'));
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_recon_store_chunk((SELECT id FROM tmp_funding WHERE name='batch'),1,10,100,jsonb_build_array(jsonb_build_object(
 'rowNumber',1,'trackingNumber','TRACK-RC-1','shipmentId','00006410-0000-4000-8000-000000000001','tenantId','00000100-0000-0000-0000-000000000001',
 'matchStatus','AUTO_MATCHED','discrepancies','[]'::jsonb,'expectedFeeVnd','22000','actualFeeVnd','22000','feeDifferenceVnd','0',
 'expectedCodVnd','230000','collectedCodVnd','230000','remittedCodVnd','208000','codDifferenceVnd','0','withheldFreightVnd','22000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb)));
SELECT orca_test_error($q$SELECT orca_recon_link_remittance((SELECT id FROM tmp_funding WHERE name='batch'),'worker',208000,now(),'synthetic')$q$,'42501','worker cannot verify bank evidence');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_error($q$SELECT orca_recon_complete_batch((SELECT id FROM tmp_funding WHERE name='batch'))$q$,'23514','CSV alone cannot credit COD');
SELECT orca_recon_link_remittance((SELECT id FROM tmp_funding WHERE name='batch'),'synthetic-transfer-1',100000,now(),'synthetic bank receipt 1');
SELECT orca_test_error($q$SELECT orca_recon_complete_batch((SELECT id FROM tmp_funding WHERE name='batch'))$q$,'23514','partial funding cannot complete a batch');
SELECT orca_recon_link_remittance((SELECT id FROM tmp_funding WHERE name='batch'),'synthetic-transfer-2',108000,now(),'synthetic bank receipt 2');
SELECT orca_test_assert((orca_recon_link_remittance((SELECT id FROM tmp_funding WHERE name='batch'),'synthetic-transfer-2',108000,now(),'synthetic bank receipt 2')->>'isReplay')::boolean,'identical evidence replays');
SELECT orca_test_error($q$SELECT orca_recon_link_remittance((SELECT id FROM tmp_funding WHERE name='other'),'synthetic-transfer-2',108000,now(),'synthetic bank receipt 2')$q$,'23505','one bank transfer cannot fund two batches');
SELECT orca_test_assert((orca_recon_complete_batch((SELECT id FROM tmp_funding WHERE name='batch'))->>'creditedVnd')='230000','two bank transfers cover net COD while gross COD credits once');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT verified_remittance_used_vnd=208000 FROM reconciliation_batches WHERE id=(SELECT id FROM tmp_funding WHERE name='batch')),'net funding usage is persisted once');
SELECT orca_test_error($q$UPDATE reconciliation_batches SET verified_remittance_used_vnd=0 WHERE id=(SELECT id FROM tmp_funding WHERE name='batch')$q$,'23514','bank usage cannot be reset by direct writes');
SELECT orca_test_assert((SELECT count(*)=1 FROM reconciliation_postings WHERE shipment_id='00006410-0000-4000-8000-000000000001'),'funded completion creates one posting');
SELECT orca_test_error($q$UPDATE reconciliation_batch_remittances SET amount_vnd=999999$q$,'23514','bank evidence is immutable');
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;

-- Synthetic fixtures only; SS-1288 carrier settlement batches (object-storage streaming). Run after ss-1315-waybill-cancel.sql.
BEGIN;
UPDATE carriers SET code='GHN' WHERE id='00001000-0000-0000-0000-000000000001';
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006400-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
 VALUES('00006410-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006400-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'DELIVERED','TRACK-RC-1','s6-recon','CONFIRMED',230000,'{"test":true}','{"version":2}',19000,25000,now());
UPDATE shipments SET carrier_charged_fee_vnd=22000 WHERE id='00006410-0000-4000-8000-000000000001';
INSERT INTO return_orders (id,tenant_id,fulfillment_order_id,origin_warehouse_id,return_kind,status,requested_at,authorized_by_platform_user_id,reverse_parcel,reason,pickup_address,updated_at)
 VALUES ('00006420-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic return','{"line1":"Synthetic address"}',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at,direction,return_order_id)
 SELECT '00006410-0000-4000-8000-000000000002',tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,500,14000,'LABEL_CREATED','TRACK-RC-RETURN','orca-r-00006420-0000-4000-8000-000000000001','CONFIRMED',0,rating_snapshot,dispatch_snapshot,14000,15000,now(),'RETURN','00006420-0000-4000-8000-000000000001'
 FROM shipments WHERE id='00006410-0000-4000-8000-000000000001';
CREATE TEMP TABLE tmp_funding(name text PRIMARY KEY,id uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON tmp_funding TO app_user,orca_worker_app;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
INSERT INTO tmp_funding SELECT 'batch',(orca_recon_create_batch('GHN','funding.csv',repeat('c',64),1,10,100)->>'batchId')::uuid;
INSERT INTO tmp_funding SELECT 'other',(orca_recon_create_batch('GHN','other.csv',repeat('d',64),1,10,100)->>'batchId')::uuid;
SELECT orca_recon_mark_file_ready((SELECT id FROM tmp_funding WHERE name='batch'));
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_recon_store_chunk((SELECT id FROM tmp_funding WHERE name='batch'),1,10,100,jsonb_build_array(jsonb_build_object(
 'rowNumber',1,'trackingNumber','TRACK-RC-1','shipmentId','00006410-0000-4000-8000-000000000001','tenantId','00000100-0000-0000-0000-000000000001',
 'matchStatus','AUTO_MATCHED','discrepancies','["COD_MISMATCH"]'::jsonb,'expectedFeeVnd','22000','actualFeeVnd','22000','feeDifferenceVnd','0',
 'expectedCodVnd','230000','collectedCodVnd','200000','remittedCodVnd','178000','codDifferenceVnd','-30000','withheldFreightVnd','22000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb)));
SELECT orca_test_error($q$SELECT orca_recon_link_remittance((SELECT id FROM tmp_funding WHERE name='batch'),'worker',208000,now(),'synthetic')$q$,'42501','worker cannot verify bank evidence');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.update',true);
SELECT orca_recon_complete_batch((SELECT id FROM tmp_funding WHERE name='batch'));
INSERT INTO tmp_funding SELECT 'dispute',(orca_recon_open_dispute((SELECT id FROM tmp_funding WHERE name='batch'),ARRAY[1],NULL,'Synthetic COD discrepancy')->>'id')::uuid;
SELECT orca_test_error($q$SELECT orca_recon_update_dispute((SELECT id FROM tmp_funding WHERE name='dispute'),1,'RESOLVED',NULL,210000,'agreed','[{"rowNumber":1,"amountVnd":"210000"}]'::jsonb)$q$,'23514','unfunded resolution rolls back');
SELECT orca_recon_link_remittance((SELECT id FROM tmp_funding WHERE name='batch'),'synthetic-dispute-transfer',188000,now(),'synthetic bank receipt');
SELECT orca_test_error($q$SELECT orca_recon_update_dispute((SELECT id FROM tmp_funding WHERE name='dispute'),1,'RESOLVED',NULL,210000,'agreed')$q$,'23514','COD resolution requires row allocations');
SELECT orca_test_assert((orca_recon_update_dispute((SELECT id FROM tmp_funding WHERE name='dispute'),1,'RESOLVED',NULL,210000,'agreed','[{"rowNumber":1,"amountVnd":"210000"}]'::jsonb)->>'status')='RESOLVED','funded COD resolution posts atomically');
SELECT orca_test_error($q$SELECT orca_recon_update_dispute((SELECT id FROM tmp_funding WHERE name='dispute'),1,'RESOLVED',NULL,210000,'agreed','[{"rowNumber":1,"amountVnd":"210000"}]'::jsonb)$q$,'40001','replayed resolution cannot double-credit');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=1 FROM reconciliation_postings WHERE shipment_id='00006410-0000-4000-8000-000000000001'),'resolved COD has one durable posting');
SELECT orca_test_assert((SELECT sum(signed_amount_vnd)=210000 FROM seller_ledger_entries WHERE source_type IN ('RECONCILIATION_POSTING','CARRIER_DISPUTE')),'COD plus explicit adjustment equals the agreed amount');
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;

-- Synthetic fixtures only; SS-1288 carrier settlement batches (object-storage streaming). Run after ss-1315-waybill-cancel.sql.
BEGIN;
UPDATE carriers SET code='GHN' WHERE id='00001000-0000-0000-0000-000000000001';
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006400-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
 VALUES('00006410-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006400-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'DELIVERED','TRACK-RC-1','s6-recon','CONFIRMED',230000,'{"test":true}','{"version":2}',19000,25000,now());
UPDATE shipments SET carrier_charged_fee_vnd=22000 WHERE id='00006410-0000-4000-8000-000000000001';
INSERT INTO return_orders (id,tenant_id,fulfillment_order_id,origin_warehouse_id,return_kind,status,requested_at,authorized_by_platform_user_id,reverse_parcel,reason,pickup_address,updated_at)
 VALUES ('00006420-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic return','{"line1":"Synthetic address"}',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at,direction,return_order_id)
 SELECT '00006410-0000-4000-8000-000000000002',tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,500,14000,'LABEL_CREATED','TRACK-RC-RETURN','orca-r-00006420-0000-4000-8000-000000000001','CONFIRMED',0,rating_snapshot,dispatch_snapshot,14000,15000,now(),'RETURN','00006420-0000-4000-8000-000000000001'
 FROM shipments WHERE id='00006410-0000-4000-8000-000000000001';
CREATE TEMP TABLE tmp_sepay(batch uuid,other uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON tmp_sepay TO app_user;
INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,payload_hash,masked_payload,received_at,processing_state)
VALUES('00006600-0000-4000-8000-000000000001','SEPAY','PRODUCTION','synthetic-account','synthetic-production',true,repeat('f',64),'{"version":"1.0","amountVnd":"208000"}',now(),'VERIFIED'),
('00006600-0000-4000-8000-000000000002','SEPAY','SANDBOX','synthetic-account','synthetic-sandbox',true,repeat('e',64),'{"version":"1.0","amountVnd":"208000"}',now(),'VERIFIED');
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
INSERT INTO tmp_sepay SELECT (orca_recon_create_batch('GHN','sepay-1.csv',repeat('e',64),1,10,100)->>'batchId')::uuid,
 (orca_recon_create_batch('GHN','sepay-2.csv',repeat('f',64),1,10,100)->>'batchId')::uuid;
SELECT set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_error($q$SELECT orca_recon_link_sepay((SELECT batch FROM tmp_sepay),'00006600-0000-4000-8000-000000000002')$q$,'23514','sandbox bank evidence cannot fund COD');
SELECT orca_test_assert(NOT (orca_recon_link_sepay((SELECT batch FROM tmp_sepay),'00006600-0000-4000-8000-000000000001')->>'isReplay')::boolean,'authenticated production bank evidence is linkable');
SELECT orca_test_assert((orca_recon_link_sepay((SELECT batch FROM tmp_sepay),'00006600-0000-4000-8000-000000000001')->>'isReplay')::boolean,'SePay link retries replay');
SELECT orca_test_error($q$SELECT orca_recon_link_sepay((SELECT other FROM tmp_sepay),'00006600-0000-4000-8000-000000000001')$q$,'23505','SePay receipt cannot fund another batch');
RESET SESSION AUTHORIZATION;
SELECT orca_test_error($q$UPDATE payment_notifications SET payment_transaction_id='00006600-0000-4000-8000-000000000099',processing_state='PROCESSED' WHERE id='00006600-0000-4000-8000-000000000001'$q$,'23505','carrier bank evidence cannot later fund a seller invoice');
SELECT orca_test_assert((SELECT amount_vnd=208000 AND bank_source_namespace='SEPAY' FROM reconciliation_batch_remittances WHERE payment_notification_id='00006600-0000-4000-8000-000000000001'),'SePay amount is sourced from persisted evidence');
ROLLBACK;

-- Synthetic fixtures only; BR-39 batch fee netting (20261203100000). Run after ss-1315-waybill-cancel.sql.
BEGIN;
UPDATE carriers SET code='GHN' WHERE id='00001000-0000-0000-0000-000000000001';
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006400-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
 VALUES('00006410-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006400-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'DELIVERED','TRACK-RC-1','s6-recon','CONFIRMED',230000,'{"test":true}','{"version":2}',19000,25000,now());
UPDATE shipments SET carrier_charged_fee_vnd=22000 WHERE id='00006410-0000-4000-8000-000000000001';
INSERT INTO return_orders (id,tenant_id,fulfillment_order_id,origin_warehouse_id,return_kind,status,requested_at,authorized_by_platform_user_id,reverse_parcel,reason,pickup_address,updated_at)
 VALUES ('00006420-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic return','{"line1":"Synthetic address"}',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at,direction,return_order_id)
 SELECT '00006410-0000-4000-8000-000000000002',tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,500,14000,'LABEL_CREATED','TRACK-RC-RETURN','orca-r-00006420-0000-4000-8000-000000000001','CONFIRMED',0,rating_snapshot,dispatch_snapshot,14000,15000,now(),'RETURN','00006420-0000-4000-8000-000000000001'
 FROM shipments WHERE id='00006410-0000-4000-8000-000000000001';
CREATE TEMP TABLE tmp_netting(name text PRIMARY KEY,id uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON tmp_netting TO app_user,orca_worker_app;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
INSERT INTO tmp_netting SELECT 'netting',(orca_recon_create_batch('GHN','netting.csv',repeat('a',64),3,10,100)->>'batchId')::uuid;
SELECT orca_recon_mark_file_ready((SELECT id FROM tmp_netting WHERE name='netting'));
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_recon_store_chunk((SELECT id FROM tmp_netting WHERE name='netting'),1,10,100,jsonb_build_array(
jsonb_build_object('rowNumber',1,'trackingNumber','TRACK-RC-1','shipmentId','00006410-0000-4000-8000-000000000001','tenantId','00000100-0000-0000-0000-000000000001',
 'matchStatus','AUTO_MATCHED','discrepancies','[]'::jsonb,'expectedFeeVnd','22000','actualFeeVnd','22000','feeDifferenceVnd','0',
 'expectedCodVnd','230000','collectedCodVnd','230000','remittedCodVnd','208000','codDifferenceVnd','0','withheldFreightVnd','22000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb),
jsonb_build_object('rowNumber',2,'trackingNumber','TRACK-RC-RETURN','shipmentId','00006410-0000-4000-8000-000000000002','tenantId','00000100-0000-0000-0000-000000000001',
 'matchStatus','AUTO_MATCHED','discrepancies','[]'::jsonb,'expectedFeeVnd','14000','actualFeeVnd','14000','feeDifferenceVnd','0',
 'expectedCodVnd','0','collectedCodVnd','0','remittedCodVnd','-14000','codDifferenceVnd','0','withheldFreightVnd','14000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb),
jsonb_build_object('rowNumber',3,'trackingNumber','TRACK-RC-UNKNOWN','shipmentId','','tenantId','',
 'matchStatus','NOT_FOUND','discrepancies','["NOT_FOUND"]'::jsonb,'expectedFeeVnd','0','actualFeeVnd','50000','feeDifferenceVnd','50000',
 'expectedCodVnd','0','collectedCodVnd','0','remittedCodVnd','-50000','codDifferenceVnd','0','withheldFreightVnd','50000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb)));
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.update',true);
-- Carrier transfer = 208000 - 14000 - 50000. ORCA nets the matched return fee but not the unknown waybill.
SELECT orca_recon_link_remittance((SELECT id FROM tmp_netting WHERE name='netting'),'synthetic-netting-1',144000,now(),'synthetic bank receipt');
SELECT orca_test_error($q$SELECT orca_recon_complete_batch((SELECT id FROM tmp_netting WHERE name='netting'))$q$,'23514','fees on unmatched waybills do not reduce required cash');
SELECT orca_recon_link_remittance((SELECT id FROM tmp_netting WHERE name='netting'),'synthetic-netting-2',49999,now(),'synthetic bank receipt');
SELECT orca_test_error($q$SELECT orca_recon_complete_batch((SELECT id FROM tmp_netting WHERE name='netting'))$q$,'23514','one VND short of net-of-statement cash cannot complete');
SELECT orca_recon_link_remittance((SELECT id FROM tmp_netting WHERE name='netting'),'synthetic-netting-3',1,now(),'synthetic bank receipt');
SELECT orca_test_assert((orca_recon_complete_batch((SELECT id FROM tmp_netting WHERE name='netting'))->>'creditedVnd')='230000','zero-COD return fee withheld by the carrier funds gross COD credit');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT verified_remittance_used_vnd=208000 FROM reconciliation_batches WHERE id=(SELECT id FROM tmp_netting WHERE name='netting')),'usage still records net COD of credited parcels');
SELECT orca_test_assert((SELECT count(*)=0 FROM reconciliation_postings WHERE shipment_id='00006410-0000-4000-8000-000000000002'),'the netted return leg posts nothing');
SELECT orca_test_assert((SELECT count(*)=1 AND sum(signed_amount_vnd)=230000 FROM seller_ledger_entries WHERE evidence_ref LIKE 'reconciliation:'||(SELECT id FROM tmp_netting WHERE name='netting')||':%'),'netting adds no ledger effect beyond the gross COD credit');
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;

-- Synthetic fixtures only; BR-39 batch fee netting (20261203100000). Run after ss-1315-waybill-cancel.sql.
BEGIN;
UPDATE carriers SET code='GHN' WHERE id='00001000-0000-0000-0000-000000000001';
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006400-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
 VALUES('00006410-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006400-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'DELIVERED','TRACK-RC-1','s6-recon','CONFIRMED',230000,'{"test":true}','{"version":2}',19000,25000,now());
UPDATE shipments SET carrier_charged_fee_vnd=22000 WHERE id='00006410-0000-4000-8000-000000000001';
INSERT INTO return_orders (id,tenant_id,fulfillment_order_id,origin_warehouse_id,return_kind,status,requested_at,authorized_by_platform_user_id,reverse_parcel,reason,pickup_address,updated_at)
 VALUES ('00006420-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic return','{"line1":"Synthetic address"}',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at,direction,return_order_id)
 SELECT '00006410-0000-4000-8000-000000000002',tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,500,14000,'LABEL_CREATED','TRACK-RC-RETURN','orca-r-00006420-0000-4000-8000-000000000001','CONFIRMED',0,rating_snapshot,dispatch_snapshot,14000,15000,now(),'RETURN','00006420-0000-4000-8000-000000000001'
 FROM shipments WHERE id='00006410-0000-4000-8000-000000000001';
CREATE TEMP TABLE tmp_netting(name text PRIMARY KEY,id uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON tmp_netting TO app_user,orca_worker_app;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
INSERT INTO tmp_netting SELECT 'over',(orca_recon_create_batch('GHN','over.csv',repeat('b',64),2,10,100)->>'batchId')::uuid;
INSERT INTO tmp_netting SELECT 'again',(orca_recon_create_batch('GHN','again.csv',repeat('9',64),1,10,100)->>'batchId')::uuid;
SELECT orca_recon_mark_file_ready((SELECT id FROM tmp_netting WHERE name='over')),orca_recon_mark_file_ready((SELECT id FROM tmp_netting WHERE name='again'));
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_recon_store_chunk((SELECT id FROM tmp_netting WHERE name='over'),1,10,100,jsonb_build_array(
jsonb_build_object('rowNumber',1,'trackingNumber','TRACK-RC-1','shipmentId','00006410-0000-4000-8000-000000000001','tenantId','00000100-0000-0000-0000-000000000001',
 'matchStatus','AUTO_MATCHED','discrepancies','[]'::jsonb,'expectedFeeVnd','22000','actualFeeVnd','22000','feeDifferenceVnd','0',
 'expectedCodVnd','230000','collectedCodVnd','230000','remittedCodVnd','208000','codDifferenceVnd','0','withheldFreightVnd','22000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb),
jsonb_build_object('rowNumber',2,'trackingNumber','TRACK-RC-RETURN','shipmentId','00006410-0000-4000-8000-000000000002','tenantId','00000100-0000-0000-0000-000000000001',
 'matchStatus','AUTO_MATCHED','discrepancies','["OVERCHARGED"]'::jsonb,'expectedFeeVnd','14000','actualFeeVnd','20000','feeDifferenceVnd','6000',
 'expectedCodVnd','0','collectedCodVnd','0','remittedCodVnd','-20000','codDifferenceVnd','0','withheldFreightVnd','20000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb)));
SELECT orca_recon_store_chunk((SELECT id FROM tmp_netting WHERE name='again'),1,10,100,jsonb_build_array(
jsonb_build_object('rowNumber',1,'trackingNumber','TRACK-RC-RETURN','shipmentId','00006410-0000-4000-8000-000000000002','tenantId','00000100-0000-0000-0000-000000000001',
 'matchStatus','AUTO_MATCHED','discrepancies','[]'::jsonb,'expectedFeeVnd','14000','actualFeeVnd','14000','feeDifferenceVnd','0',
 'expectedCodVnd','0','collectedCodVnd','0','remittedCodVnd','-14000','codDifferenceVnd','0','withheldFreightVnd','14000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb)));
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.update',true);
-- Carrier withheld 20000 against an expected 14000: only 14000 is netted, the excess is a dispute.
SELECT orca_recon_link_remittance((SELECT id FROM tmp_netting WHERE name='over'),'synthetic-over-1',188000,now(),'synthetic bank receipt');
SELECT orca_test_error($q$SELECT orca_recon_complete_batch((SELECT id FROM tmp_netting WHERE name='over'))$q$,'23514','overcharged freight is netted only up to the expected fee');
SELECT orca_recon_link_remittance((SELECT id FROM tmp_netting WHERE name='over'),'synthetic-over-2',6000,now(),'synthetic bank receipt');
SELECT orca_test_assert((orca_recon_complete_batch((SELECT id FROM tmp_netting WHERE name='over'))->>'creditedVnd')='230000','capped netting plus received cash completes the batch');
RESET SESSION AUTHORIZATION;
SELECT orca_test_error($q$SELECT orca_recon_require_funding((SELECT id FROM tmp_netting WHERE name='again'),1)$q$,'23514','a fee netted in a completed batch cannot fund another batch');
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
