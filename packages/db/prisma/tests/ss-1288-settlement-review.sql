-- Synthetic fixtures only; SS-1288 / UC-140–143 Accountant review: manual match, export, carrier disputes.
-- Run after ss-1288-settlement-streaming.sql (that file rolls back, so the shipment fixture is recreated here).
BEGIN;
UPDATE carriers SET code='GHN' WHERE id='00001000-0000-0000-0000-000000000001';
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006400-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
 VALUES('00006410-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006400-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'DELIVERED','TRACK-RC-1','s7-review','CONFIRMED',230000,'{"test":true}','{"test":true}',19000,25000,now());
GRANT EXECUTE ON FUNCTION orca_recon_create_batch(text,text,text,integer,bigint,bigint),orca_recon_mark_file_ready(uuid),
 orca_recon_complete_batch(uuid),orca_recon_batch_records(uuid,boolean,integer,integer),
 orca_recon_manual_candidate(uuid,integer,text),orca_recon_apply_manual_match(uuid,integer,uuid,jsonb,text),
 orca_recon_export_records(uuid,boolean,integer,integer),orca_recon_open_dispute(uuid,integer[],text,text),
 orca_recon_update_dispute(uuid,integer,text,text,numeric,text),orca_recon_disputes(text,uuid,integer,timestamptz),
 orca_recon_dispute_detail(uuid) TO app_user;
CREATE TEMP TABLE tmp_review(name text PRIMARY KEY,id uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON tmp_review TO app_user,orca_worker_app;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
INSERT INTO tmp_review SELECT 'batch',(orca_recon_create_batch('GHN','review.csv',repeat('7',64),3,100,500)->>'batchId')::uuid;
SELECT orca_recon_mark_file_ready((SELECT id FROM tmp_review WHERE name='batch'));
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_recon_store_chunk((SELECT id FROM tmp_review WHERE name='batch'),1,100,500,jsonb_build_array(
 jsonb_build_object('rowNumber',1,'trackingNumber','TRACK-RC-TYPO','shipmentId','','tenantId','','matchStatus','NOT_FOUND','discrepancies','["NOT_FOUND"]'::jsonb,
  'expectedFeeVnd','0','actualFeeVnd','19000','feeDifferenceVnd','19000','expectedCodVnd','0','collectedCodVnd','230000','remittedCodVnd','211000',
  'codDifferenceVnd','','withheldFreightVnd','19000','remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',0,
  'raw',jsonb_build_object('rowNumber',1,'waybill','TRACK-RC-TYPO','status','DELIVERED','codCollectedVnd','230000','shippingFeeVnd','19000','returnFeeVnd','0','netVnd','211000')),
 jsonb_build_object('rowNumber',2,'trackingNumber','GHOST-1','shipmentId','','tenantId','','matchStatus','NOT_FOUND','discrepancies','["NOT_FOUND"]'::jsonb,
  'expectedFeeVnd','0','actualFeeVnd','21000','feeDifferenceVnd','21000','expectedCodVnd','0','collectedCodVnd','0','remittedCodVnd','-21000',
  'codDifferenceVnd','','withheldFreightVnd','21000','remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',0,'raw','{}'::jsonb),
 jsonb_build_object('rowNumber',3,'trackingNumber','','matchStatus','INVALID','discrepancies','["INVALID_ROW:AMOUNT"]'::jsonb,'raw','{"line":"x","reason":"AMOUNT"}'::jsonb)));
-- Review functions belong to the Accountant, never the ingest worker.
SELECT orca_test_error($q$SELECT * FROM orca_recon_manual_candidate((SELECT id FROM tmp_review WHERE name='batch'),1,'TRACK-RC-1')$q$,'42501','SS-1288 review the worker cannot run manual matching');
RESET SESSION AUTHORIZATION;

-- UC-141 manual match.
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_error($q$SELECT * FROM orca_recon_manual_candidate((SELECT id FROM tmp_review WHERE name='batch'),1,'TRACK-RC-1')$q$,'42501','SS-1288 review only the Accountant reads manual-match candidates');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true);
SELECT orca_test_assert((SELECT matches=1 AND shipment_id='00006410-0000-4000-8000-000000000001' AND match_status='NOT_FOUND' AND raw->>'waybill'='TRACK-RC-TYPO'
  FROM orca_recon_manual_candidate((SELECT id FROM tmp_review WHERE name='batch'),1,'TRACK-RC-1')),'SS-1288 review candidate returns the stored row and the one same-carrier shipment');
SELECT orca_test_assert((SELECT matches=0 FROM orca_recon_manual_candidate((SELECT id FROM tmp_review WHERE name='batch'),1,'NO-SUCH')),'SS-1288 review an unknown tracking number has no candidate');
SELECT orca_test_error($q$SELECT orca_recon_apply_manual_match((SELECT id FROM tmp_review WHERE name='batch'),1,'00006410-0000-4000-8000-000000000001',
  '{"rowNumber":1,"shipmentId":"00006410-0000-4000-8000-000000000001","tenantId":"00000100-0000-0000-0000-000000000002","matchStatus":"AUTO_MATCHED"}'::jsonb,'Typo fix')$q$,
  '22023','SS-1288 review a recomputed record for another seller is rejected');
SELECT orca_test_error($q$SELECT orca_recon_apply_manual_match((SELECT id FROM tmp_review WHERE name='batch'),3,'00006410-0000-4000-8000-000000000001','{}'::jsonb,'Invalid row')$q$,
  '23514','SS-1288 review an INVALID row cannot be matched');
SELECT orca_test_error($q$SELECT orca_recon_apply_manual_match((SELECT id FROM tmp_review WHERE name='batch'),1,'00006410-0000-4000-8000-000000000001','{}'::jsonb,'x')$q$,
  '42501','SS-1288 review a manual match needs a reason');
SELECT orca_test_assert((orca_recon_apply_manual_match((SELECT id FROM tmp_review WHERE name='batch'),1,'00006410-0000-4000-8000-000000000001',
  jsonb_build_object('rowNumber',1,'trackingNumber','TRACK-RC-TYPO','shipmentId','00006410-0000-4000-8000-000000000001','tenantId','00000100-0000-0000-0000-000000000001',
   'matchStatus','AUTO_MATCHED','discrepancies','[]'::jsonb,'expectedFeeVnd','19000','actualFeeVnd','19000','feeDifferenceVnd','0','expectedCodVnd','230000',
   'collectedCodVnd','230000','remittedCodVnd','211000','codDifferenceVnd','0','withheldFreightVnd','19000','remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500),
  'Carrier typo in waybill')->>'matchStatus')='MANUALLY_MATCHED','SS-1288 review the Accountant links the typo row to the shipment');
SELECT orca_test_error($q$SELECT orca_recon_apply_manual_match((SELECT id FROM tmp_review WHERE name='batch'),2,'00006410-0000-4000-8000-000000000001',
  '{"rowNumber":2,"shipmentId":"00006410-0000-4000-8000-000000000001","tenantId":"00000100-0000-0000-0000-000000000001","matchStatus":"AUTO_MATCHED"}'::jsonb,'Again')$q$,
  'P0001','SS-1288 review one shipment cannot be matched to two rows of a batch');
SELECT orca_test_error($q$SELECT orca_recon_apply_manual_match((SELECT id FROM tmp_review WHERE name='batch'),1,'00006410-0000-4000-8000-000000000001','{"rowNumber":1}'::jsonb,'Twice')$q$,
  '23514','SS-1288 review a matched row cannot be matched again');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT r.match_status::text='MANUALLY_MATCHED' AND r.tenant_id='00000100-0000-0000-0000-000000000001' AND r.tracking_number='TRACK-RC-TYPO'
  AND o.reason='Carrier typo in waybill' AND o.matched_by_platform_user_id='00000300-0000-0000-0000-000000000005' AND o.original_tracking_number='TRACK-RC-TYPO'
  FROM reconciliation_records r JOIN reconciliation_match_overrides o ON o.record_id=r.id
  WHERE r.batch_id=(SELECT id FROM tmp_review WHERE name='batch') AND r.row_number=1),'SS-1288 review the override keeps the original waybill, reason and Accountant');

-- UC-142 export pages.
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.read',true);
SELECT orca_test_assert((SELECT array_agg(row_number ORDER BY row_number)=ARRAY[2,3] FROM orca_recon_export_records((SELECT id FROM tmp_review WHERE name='batch'),true,0,5000)),
 'SS-1288 review exceptions export omits a resolved manual match');
SELECT orca_test_assert((SELECT count(*)=3 FROM orca_recon_export_records((SELECT id FROM tmp_review WHERE name='batch'),false,0,5000)),'SS-1288 review the full export lists every row');
SELECT orca_test_assert((SELECT array_agg(row_number)=ARRAY[3] FROM orca_recon_export_records((SELECT id FROM tmp_review WHERE name='batch'),false,2,1)),'SS-1288 review export pages resume after the last row');
SELECT orca_test_error($q$SELECT * FROM orca_recon_export_records((SELECT id FROM tmp_review WHERE name='batch'),true,0,5001)$q$,'42501','SS-1288 review export page size is bounded');
SELECT orca_test_error($q$SELECT * FROM orca_recon_export_records('00000000-0000-4000-8000-00000000dead',true,0,10)$q$,'P0002','SS-1288 review export of an unknown batch is not found');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true);
SELECT orca_test_error($q$SELECT * FROM orca_recon_export_records((SELECT id FROM tmp_review WHERE name='batch'),true,0,10)$q$,'42501','SS-1288 review only the Accountant exports');

-- UC-143 disputes.
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_error($q$SELECT orca_recon_open_dispute((SELECT id FROM tmp_review WHERE name='batch'),ARRAY[3],NULL,NULL)$q$,'23514','SS-1288 review an INVALID row is not disputable');
SELECT orca_test_error($q$SELECT orca_recon_open_dispute((SELECT id FROM tmp_review WHERE name='batch'),ARRAY[1],NULL,NULL)$q$,'23514','SS-1288 review a resolved match without discrepancy is not disputable');
INSERT INTO tmp_review SELECT 'dispute',(orca_recon_open_dispute((SELECT id FROM tmp_review WHERE name='batch'),ARRAY[2],NULL,'Unknown waybill billed')->>'id')::uuid;
SELECT orca_test_error($q$SELECT orca_recon_open_dispute((SELECT id FROM tmp_review WHERE name='batch'),ARRAY[2],NULL,NULL)$q$,'23505','SS-1288 review a row is disputed only once');
SELECT orca_test_error($q$SELECT orca_recon_update_dispute((SELECT id FROM tmp_review WHERE name='dispute'),1,'SUBMITTED',NULL,NULL,NULL)$q$,'23514','SS-1288 review a submission needs a carrier reference or a note');
SELECT orca_test_error($q$SELECT orca_recon_update_dispute((SELECT id FROM tmp_review WHERE name='dispute'),1,'ACKNOWLEDGED',NULL,NULL,NULL)$q$,'23514','SS-1288 review OPEN cannot skip to ACKNOWLEDGED');
SELECT orca_test_assert((orca_recon_update_dispute((SELECT id FROM tmp_review WHERE name='dispute'),1,'SUBMITTED','GHN-TICKET-9',NULL,'Sent by email')->>'version')='2','SS-1288 review submit records the carrier ticket');
SELECT orca_test_error($q$SELECT orca_recon_update_dispute((SELECT id FROM tmp_review WHERE name='dispute'),1,'ACKNOWLEDGED',NULL,NULL,NULL)$q$,'40001','SS-1288 review a stale version is rejected');
SELECT orca_test_assert((orca_recon_update_dispute((SELECT id FROM tmp_review WHERE name='dispute'),2,NULL,NULL,NULL,'Carrier asked for proof')->>'version')='3','SS-1288 review a note appends correspondence');
SELECT orca_test_error($q$SELECT orca_recon_update_dispute((SELECT id FROM tmp_review WHERE name='dispute'),3,'RESOLVED',NULL,NULL,NULL)$q$,'23514','SS-1288 review resolving needs the agreed amount');
SELECT orca_test_error($q$SELECT orca_recon_update_dispute((SELECT id FROM tmp_review WHERE name='dispute'),3,'RESOLVED',NULL,10.5,NULL)$q$,'23514','SS-1288 review the agreed amount is integer VND');
SELECT orca_test_assert((orca_recon_update_dispute((SELECT id FROM tmp_review WHERE name='dispute'),3,'RESOLVED',NULL,21000,'Carrier refunds')->>'status')='RESOLVED','SS-1288 review the Accountant resolves the dispute');
SELECT orca_test_error($q$SELECT orca_recon_update_dispute((SELECT id FROM tmp_review WHERE name='dispute'),4,'REJECTED',NULL,NULL,NULL)$q$,'23514','SS-1288 review a closed dispute cannot change status');
SELECT set_config('app.orca_action','reconciliation.read',true);
SELECT orca_test_assert((SELECT status='RESOLVED' AND claimed_amount_vnd='21000' AND resolved_amount_vnd='21000' AND records=1 AND external_ticket_ref='GHN-TICKET-9'
  FROM orca_recon_disputes('RESOLVED',(SELECT id FROM tmp_review WHERE name='batch'),20,NULL)),'SS-1288 review the list filters by status and batch');
SELECT orca_test_assert((SELECT jsonb_array_length(d->'events')=4 AND d->'items'->0->>'trackingNumber'='GHOST-1' AND d->>'carrierCode'='GHN'
  FROM (SELECT orca_recon_dispute_detail((SELECT id FROM tmp_review WHERE name='dispute')) d) x),'SS-1288 review detail shows disputed rows and the full correspondence');
SELECT set_config('app.orca_action','reconciliation.update',true);
SELECT orca_recon_link_remittance((SELECT id FROM tmp_review WHERE name='batch'),'synthetic-bank-ss-1288-settlement-review.sql',1000000,now()-interval '1 hour','synthetic bank receipt');
SELECT orca_test_assert((orca_recon_complete_batch((SELECT id FROM tmp_review WHERE name='batch'))->>'creditedVnd')='230000','SS-1288 review completion credits the manually matched parcel COD');
-- A locked batch refuses manual matching with a business error the API maps to 409, not a masked 23505.
SELECT orca_test_error($q$SELECT * FROM orca_recon_manual_candidate((SELECT id FROM tmp_review WHERE name='batch'),1,'TRACK-RC-1')$q$,'P0001','SS-1288 review a completed batch refuses manual candidates');
SELECT orca_test_error($q$SELECT orca_recon_apply_manual_match((SELECT id FROM tmp_review WHERE name='batch'),1,'00006410-0000-4000-8000-000000000001','{"rowNumber":1}'::jsonb,'Too late')$q$,'P0001','SS-1288 review a completed batch refuses manual matches');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=1 FROM seller_ledger_entries WHERE entry_type='COD_CREDIT' AND source_type='RECONCILIATION_POSTING'),'SS-1288 review one COD_CREDIT for the manually matched parcel');
SELECT orca_test_assert((SELECT count(*)=0 FROM seller_ledger_entries WHERE evidence_ref LIKE 'dispute:%'),'SS-1288 review resolving a dispute posts no money');
SELECT orca_test_error($q$UPDATE carrier_dispute_events SET note='edited'$q$,'23514','SS-1288 review dispute correspondence is append-only');
ROLLBACK;
