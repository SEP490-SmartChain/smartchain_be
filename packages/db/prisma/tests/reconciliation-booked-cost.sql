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
CREATE TEMP TABLE tmp_booked(batch_id uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON tmp_booked TO app_user,orca_worker_app;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
INSERT INTO tmp_booked SELECT (orca_recon_create_batch('GHN','booked.csv',repeat('a',64),2,10,100)->>'batchId')::uuid;
SELECT orca_recon_mark_file_ready((SELECT batch_id FROM tmp_booked));
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert((SELECT expected_purchase_fee_vnd='22000' FROM orca_recon_lookup((SELECT batch_id FROM tmp_booked),ARRAY['TRACK-RC-1'])),'B1 automatic lookup prefers the booked carrier charge');
SELECT orca_test_assert((SELECT expected_purchase_fee_vnd='14000' AND expected_cod_vnd='0' FROM orca_recon_lookup((SELECT batch_id FROM tmp_booked),ARRAY['TRACK-RC-RETURN'])),'B1 reverse lookup uses the booked reverse-leg expectation');
SELECT orca_recon_store_chunk((SELECT batch_id FROM tmp_booked),1,10,100,jsonb_build_array(jsonb_build_object(
 'rowNumber',1,'trackingNumber','TRACK-RC-1','shipmentId','00006410-0000-4000-8000-000000000001','tenantId','00000100-0000-0000-0000-000000000001',
 'matchStatus','AUTO_MATCHED','discrepancies','[]'::jsonb,'expectedFeeVnd','22000','actualFeeVnd','22000','feeDifferenceVnd','0',
 'expectedCodVnd','230000','collectedCodVnd','230000','remittedCodVnd','208000','codDifferenceVnd','0','withheldFreightVnd','22000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb),
 jsonb_build_object('rowNumber',2,'trackingNumber','UNKNOWN-RETURN','shipmentId','','tenantId','',
 'matchStatus','NOT_FOUND','discrepancies','[]'::jsonb,'expectedFeeVnd','14000','actualFeeVnd','14000','feeDifferenceVnd','0',
 'expectedCodVnd','0','collectedCodVnd','500','remittedCodVnd','-13500','codDifferenceVnd','','withheldFreightVnd','14000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb)));

RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT expected_fee=22000 AND expected_fee_source='CARRIER_CHARGED' FROM reconciliation_records WHERE batch_id=(SELECT batch_id FROM tmp_booked) AND row_number=1),'B1 the fee source is persisted with its expectation');
SELECT orca_test_assert((SELECT reconciled_cost_vnd IS NULL FROM shipments WHERE id='00006410-0000-4000-8000-000000000001'),'B1 ingestion alone does not finalize cost');
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_assert((SELECT expected_purchase_fee_vnd='22000' FROM orca_recon_manual_candidate((SELECT batch_id FROM tmp_booked),1,'TRACK-RC-1')),'B1 manual candidates use the same booked charge');
SELECT orca_test_assert((SELECT expected_purchase_fee_vnd='14000' FROM orca_recon_manual_candidate((SELECT batch_id FROM tmp_booked),2,'TRACK-RC-RETURN')),'B1 manual reverse candidates use the same reverse charge');
SELECT orca_recon_apply_manual_match((SELECT batch_id FROM tmp_booked),2,'00006410-0000-4000-8000-000000000002',
 jsonb_build_object('rowNumber',2,'shipmentId','00006410-0000-4000-8000-000000000002','tenantId','00000100-0000-0000-0000-000000000001',
 'matchStatus','RETURN','discrepancies','[]'::jsonb,'expectedFeeVnd','14000','actualFeeVnd','14000','feeDifferenceVnd','0',
 'expectedCodVnd','0','collectedCodVnd','500','remittedCodVnd','-13500','codDifferenceVnd','','withheldFreightVnd','14000',
 'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500),'Synthetic corrected return reference');
SELECT orca_recon_link_remittance((SELECT batch_id FROM tmp_booked),'synthetic-bank-reconciliation-booked-cost.sql',1000000,now()-interval '1 hour','synthetic bank receipt');
SELECT orca_recon_complete_batch((SELECT batch_id FROM tmp_booked));
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT reconciled_cost_vnd=22000 FROM shipments WHERE id='00006410-0000-4000-8000-000000000001'),'B1 completion freezes actual carrier cost');
SELECT orca_test_assert((SELECT match_status='MANUALLY_MATCHED' AND expected_fee_source='PREBOOKING_QUOTE' FROM reconciliation_records WHERE batch_id=(SELECT batch_id FROM tmp_booked) AND row_number=2),'B1 manual reverse match preserves its own fee source');
SELECT orca_test_assert((SELECT reconciled_cost_vnd=14000 FROM shipments WHERE id='00006410-0000-4000-8000-000000000002'),'B1 a zero-COD return still freezes actual freight cost');
SELECT orca_test_assert((SELECT count(*)=0 FROM reconciliation_postings WHERE shipment_id='00006410-0000-4000-8000-000000000002'),'B1 a manually matched reverse row cannot credit anomalous collected COD');
ROLLBACK;
