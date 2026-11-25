-- Synthetic fixtures only; SS-1288 carrier settlement batches (object-storage streaming). Run after ss-1315-waybill-cancel.sql.
BEGIN;
UPDATE carriers SET code='GHN' WHERE id='00001000-0000-0000-0000-000000000001';
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006400-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
 VALUES('00006410-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006400-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'DELIVERED','TRACK-RC-1','s6-recon','CONFIRMED',230000,'{"test":true}','{"test":true}',19000,25000,now());
GRANT EXECUTE ON FUNCTION orca_recon_create_batch(text,text,text,integer,bigint,bigint),orca_recon_mark_file_ready(uuid),
 orca_recon_complete_batch(uuid),orca_recon_batches(integer,timestamptz),orca_recon_batch_records(uuid,boolean,integer,integer) TO app_user;
CREATE TEMP TABLE tmp_recon(name text PRIMARY KEY,id uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON tmp_recon TO app_user,orca_worker_app;

-- Upload: Accountant only; the batch is not claimable until its object is stored and marked ready.
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
SELECT orca_test_error($q$SELECT orca_recon_create_batch('GHN','a.csv',repeat('a',64),1,10,20)$q$,'42501','SS-1288 recon only the Accountant uploads settlement files');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true);
INSERT INTO tmp_recon SELECT 'first',(orca_recon_create_batch('ghn','first.csv',repeat('1',64),4,100,400)->>'batchId')::uuid;
SELECT orca_test_assert((SELECT (r->>'duplicate')::boolean AND NOT (r->>'fileReady')::boolean FROM (SELECT orca_recon_create_batch('GHN','again.csv',repeat('1',64),4,100,400) r) x),'SS-1288 recon re-uploading the same bytes returns the unfinished batch to resume storing');
SELECT orca_test_error($q$SELECT orca_recon_create_batch('NOPE','x.csv',repeat('2',64),1,10,20)$q$,'P0002','SS-1288 recon rejects an unknown carrier');
SELECT orca_test_error($q$SELECT orca_recon_create_batch('GHN','x.csv','not-a-checksum',1,10,20)$q$,'42501','SS-1288 recon rejects a malformed checksum');
SELECT orca_test_error($q$SELECT orca_recon_create_batch('GHN','x.csv',repeat('3',64),1,30,20)$q$,'42501','SS-1288 recon rejects a data offset beyond the file size');
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM orca_recon_next_batch()),'SS-1288 recon a batch whose file is not stored yet is not claimed');
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
SELECT orca_test_assert(orca_recon_mark_file_ready((SELECT id FROM tmp_recon WHERE name='first')),'SS-1288 recon the Accountant marks the stored file ready');
SELECT set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_error($q$SELECT orca_recon_complete_batch((SELECT id FROM tmp_recon WHERE name='first'))$q$,'23514','SS-1288 recon a batch cannot be completed before every row is processed');
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert((SELECT batch_id=(SELECT id FROM tmp_recon WHERE name='first') AND checkpoint_row=0 AND checkpoint_byte=100
  AND file_key='reconciliation-settlements/'||batch_id||'.csv' AND file_bytes=400 FROM orca_recon_next_batch()),'SS-1288 recon worker claims only metadata and the byte checkpoint');
SELECT orca_test_assert((SELECT matches=1 AND shipment_id='00006410-0000-4000-8000-000000000001' AND expected_cod_vnd='230000' FROM orca_recon_lookup((SELECT id FROM tmp_recon WHERE name='first'),ARRAY['TRACK-RC-1','NOPE']) WHERE tracking_number='TRACK-RC-1'),'SS-1288 recon lookup returns the frozen expectation of the batch carrier shipment');
CREATE TEMP TABLE tmp_chunk ON COMMIT DROP AS SELECT
 jsonb_build_object('rowNumber',1,'trackingNumber','TRACK-RC-1','shipmentId','00006410-0000-4000-8000-000000000001','tenantId','00000100-0000-0000-0000-000000000001',
  'matchStatus','AUTO_MATCHED','discrepancies','[]'::jsonb,'expectedFeeVnd','19000','actualFeeVnd','19000','feeDifferenceVnd','0','expectedCodVnd','230000',
  'collectedCodVnd','230000','remittedCodVnd','211000','codDifferenceVnd','0','withheldFreightVnd','19000','remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb) AS matched,
 jsonb_build_object('rowNumber',2,'trackingNumber','NOPE','shipmentId','','tenantId','','matchStatus','NOT_FOUND','discrepancies','["NOT_FOUND"]'::jsonb,
  'expectedFeeVnd','0','actualFeeVnd','19000','feeDifferenceVnd','19000','expectedCodVnd','0','collectedCodVnd','5000','remittedCodVnd','-14000','codDifferenceVnd','',
  'withheldFreightVnd','19000','remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',0,'raw','{}'::jsonb) AS missing,
 jsonb_build_object('rowNumber',3,'trackingNumber','','matchStatus','INVALID','discrepancies','["INVALID_ROW:STATUS"]'::jsonb,'raw','{"line":"x","reason":"STATUS"}'::jsonb) AS invalid,
 jsonb_build_object('rowNumber',4,'trackingNumber','TRACK-RC-1','shipmentId','00006410-0000-4000-8000-000000000001','tenantId','00000100-0000-0000-0000-000000000001',
  'matchStatus','AUTO_MATCHED','discrepancies','[]'::jsonb,'expectedFeeVnd','19000','actualFeeVnd','19000','feeDifferenceVnd','0','expectedCodVnd','230000',
  'collectedCodVnd','230000','remittedCodVnd','211000','codDifferenceVnd','0','withheldFreightVnd','19000','remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb) AS repeated,
 jsonb_build_object('rowNumber',1,'trackingNumber','TRACK-RC-R','matchStatus','RETURN','discrepancies','[]'::jsonb,'expectedFeeVnd','34000','actualFeeVnd','34000',
  'feeDifferenceVnd','0','expectedCodVnd','0','collectedCodVnd','0','remittedCodVnd','-34000','codDifferenceVnd','','withheldFreightVnd','34000',
  'remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',0,'raw','{}'::jsonb) AS returned;
SELECT orca_test_assert(orca_recon_store_chunk((SELECT id FROM tmp_recon WHERE name='first'),1,100,250,(SELECT jsonb_build_array(matched,missing) FROM tmp_chunk))=2,'SS-1288 recon worker stores a chunk and advances row and byte checkpoints');
SELECT orca_test_assert(orca_recon_store_chunk((SELECT id FROM tmp_recon WHERE name='first'),1,100,250,(SELECT jsonb_build_array(matched,missing) FROM tmp_chunk))=2,'SS-1288 recon replaying a stored chunk after a restart is a no-op');
SELECT orca_test_assert(orca_recon_store_chunk((SELECT id FROM tmp_recon WHERE name='first'),3,120,300,(SELECT jsonb_build_array(invalid,repeated) FROM tmp_chunk))=2,'SS-1288 recon a chunk at the wrong byte offset is ignored');
SELECT orca_test_error($q$SELECT orca_recon_store_chunk((SELECT id FROM tmp_recon WHERE name='first'),3,250,500,(SELECT jsonb_build_array(invalid,repeated) FROM tmp_chunk))$q$,'23514','SS-1288 recon a chunk cannot run past the file size');
SELECT orca_test_assert(orca_recon_store_chunk((SELECT id FROM tmp_recon WHERE name='first'),3,250,400,(SELECT jsonb_build_array(invalid,repeated) FROM tmp_chunk))=4,'SS-1288 recon invalid and repeated rows are stored and the batch completes ingestion');
SELECT orca_test_assert((SELECT count(*)=0 FROM orca_recon_next_batch()),'SS-1288 recon a fully processed batch is no longer claimed');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=4 FROM reconciliation_records WHERE batch_id=(SELECT id FROM tmp_recon WHERE name='first')),'SS-1288 recon resume never duplicates a row');
SELECT orca_test_assert((SELECT match_status::text='INVALID' AND discrepancy_types=ARRAY['INVALID_ROW:STATUS'] FROM reconciliation_records WHERE batch_id=(SELECT id FROM tmp_recon WHERE name='first') AND row_number=3),'SS-1288 recon a malformed row is kept as INVALID evidence');
SELECT orca_test_assert((SELECT match_status::text='INVALID' AND discrepancy_types=ARRAY['DUPLICATE_WAYBILL'] AND shipment_id IS NULL FROM reconciliation_records WHERE batch_id=(SELECT id FROM tmp_recon WHERE name='first') AND row_number=4),'SS-1288 recon a repeated waybill in one file is INVALID and detached from the shipment');
SELECT orca_test_assert((SELECT expected_fee_source='PREBOOKING_QUOTE' FROM reconciliation_records WHERE batch_id=(SELECT id FROM tmp_recon WHERE name='first') AND row_number=1),'B1 legacy records retain prebooking fee source');
SELECT orca_test_error($q$SELECT orca_recon_store_chunk((SELECT id FROM tmp_recon WHERE name='first'),5,400,400,'[{}]'::jsonb)$q$,'42501','SS-1288 recon chunk storage is worker-only');

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.read',true);
SELECT orca_test_assert((SELECT matched=1 AND exceptions=3 AND processed_rows=4 FROM orca_recon_batches(20,NULL) WHERE id=(SELECT id FROM tmp_recon WHERE name='first')),'SS-1288 recon batch totals show matched rows and exceptions');
SELECT orca_test_assert((SELECT count(*)=3 FROM orca_recon_batch_records((SELECT id FROM tmp_recon WHERE name='first'),true,0,50)),'SS-1288 recon exception view lists unmatched, invalid and duplicate rows');
SELECT set_config('app.orca_action','reconciliation.update',true);
SELECT orca_recon_link_remittance((SELECT id FROM tmp_recon WHERE name='first'),'synthetic-bank-ss-1288-settlement-streaming.sql',1000000,now()-interval '1 hour','synthetic bank receipt');
SELECT orca_test_assert((orca_recon_complete_batch((SELECT id FROM tmp_recon WHERE name='first'))->>'creditedVnd')='230000','SS-1288 recon completing the batch credits the matched parcel COD once despite the repeated row');
-- A completed batch is a business conflict, not a database unique-index violation.
SELECT orca_test_error($q$SELECT orca_recon_complete_batch((SELECT id FROM tmp_recon WHERE name='first'))$q$,'P0001','SS-1288 recon a locked batch cannot be completed again');
DO $$
BEGIN
 BEGIN
  PERFORM orca_recon_complete_batch((SELECT id FROM tmp_recon WHERE name='first'));
  RAISE EXCEPTION 'Completed batch was accepted twice';
 EXCEPTION WHEN raise_exception THEN
  PERFORM orca_test_assert(SQLERRM='BATCH_ALREADY_COMPLETED',
   'SS-1288 completed-batch conflict retains its exact business reason through Prisma');
 END;
END $$;
SELECT set_config('app.orca_action','reconciliation.create',true);
INSERT INTO tmp_recon SELECT 'second',(orca_recon_create_batch('GHN','second.csv',repeat('4',64),2,50,200)->>'batchId')::uuid;
SELECT orca_recon_mark_file_ready((SELECT id FROM tmp_recon WHERE name='second'));
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert(orca_recon_store_chunk((SELECT id FROM tmp_recon WHERE name='second'),1,50,200,(SELECT jsonb_build_array(matched||'{"actualFeeVnd":"21000","feeDifferenceVnd":"2000","withheldFreightVnd":"21000","remittedCodVnd":"209000","discrepancies":["OVERCHARGED"]}'::jsonb,returned||'{"rowNumber":2}'::jsonb) FROM tmp_chunk))=2,'SS-1288 recon a later batch may report the same parcel again and a return row is stored');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT match_status::text='RETURN' FROM reconciliation_records WHERE batch_id=(SELECT id FROM tmp_recon WHERE name='second') AND row_number=2),'SS-1288 recon returned parcels are recorded as RETURN');
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_assert((SELECT (r->>'postedCount')='0' AND (r->>'skippedAlreadyCredited')='1' FROM (SELECT orca_recon_complete_batch((SELECT id FROM tmp_recon WHERE name='second')) AS r) x),'SS-1288 recon a parcel already credited by another batch is not credited again');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT reconciled_cost_vnd=19000 FROM shipments WHERE id='00006410-0000-4000-8000-000000000001'),'B1 second batch cannot overwrite reconciled cost');
SELECT orca_test_assert((SELECT count(*)=1 AND sum(signed_amount_vnd)=230000 FROM seller_ledger_entries WHERE entry_type='COD_CREDIT' AND source_type='RECONCILIATION_POSTING'),'SS-1288 recon exactly one COD_CREDIT ledger entry per parcel');
SELECT orca_test_assert((SELECT count(*)=1 FROM reconciliation_postings WHERE shipment_id='00006410-0000-4000-8000-000000000001' AND effect_kind='COD_CREDIT'),'SS-1288 recon exactly one posting per parcel');
SELECT orca_test_assert((SELECT status::text='COMPLETED' AND completed_by_platform_user_id='00000300-0000-0000-0000-000000000005' FROM reconciliation_batches WHERE id=(SELECT id FROM tmp_recon WHERE name='first')),'SS-1288 recon completion records the Accountant who locked the batch');
ROLLBACK;
