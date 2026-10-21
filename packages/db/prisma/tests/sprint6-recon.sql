-- Synthetic fixtures only; SS-1288 carrier settlement batches. Run after sprint6-cancel.sql.
BEGIN;
UPDATE carriers SET code='GHN' WHERE id='00001000-0000-0000-0000-000000000001';
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006400-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at)
 VALUES('00006410-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006400-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'DELIVERED','TRACK-RC-1','s6-recon','CONFIRMED',230000,'{"test":true}','{"test":true}',19000,25000,now());
GRANT EXECUTE ON FUNCTION orca_recon_create_batch(text,text,bytea,integer),orca_recon_complete_batch(uuid),
 orca_recon_batches(integer,timestamptz),orca_recon_batch_records(uuid,boolean,integer,integer) TO app_user;
CREATE TEMP TABLE s6_recon(name text PRIMARY KEY,id uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON s6_recon TO app_user,orca_worker_app;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.create',true);
SELECT orca_test_error($q$SELECT orca_recon_create_batch('GHN','a.csv','\x01'::bytea,1)$q$,'42501','S6 recon only the Accountant uploads settlement files');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true);
INSERT INTO s6_recon SELECT 'first',(orca_recon_create_batch('ghn','first.csv',convert_to('first-file','UTF8'),2)->>'batchId')::uuid;
SELECT orca_test_assert((orca_recon_create_batch('GHN','again.csv',convert_to('first-file','UTF8'),2)->>'duplicate')::boolean,'S6 recon re-uploading the same file is a duplicate, not a second batch');
SELECT orca_test_error($q$SELECT orca_recon_create_batch('NOPE','x.csv','\x01'::bytea,1)$q$,'P0002','S6 recon rejects an unknown carrier');
SELECT set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_error($q$SELECT orca_recon_complete_batch((SELECT id FROM s6_recon WHERE name='first'))$q$,'23514','S6 recon a batch cannot be completed before every row is processed');
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert((SELECT batch_id=(SELECT id FROM s6_recon WHERE name='first') AND checkpoint_row=0 AND convert_from(content,'UTF8')='first-file' FROM orca_recon_next_batch()),'S6 recon worker claims the queued batch with its file');
SELECT orca_test_assert((SELECT matches=1 AND shipment_id='00006410-0000-4000-8000-000000000001' AND expected_cod_vnd='230000' FROM orca_recon_lookup((SELECT id FROM s6_recon WHERE name='first'),ARRAY['TRACK-RC-1','NOPE']) WHERE tracking_number='TRACK-RC-1'),'S6 recon lookup returns the frozen expectation of the batch carrier shipment');
SELECT orca_test_assert((SELECT matches=0 FROM orca_recon_lookup((SELECT id FROM s6_recon WHERE name='first'),ARRAY['TRACK-RC-1','NOPE']) WHERE tracking_number='NOPE'),'S6 recon lookup reports an unknown waybill as not found');
CREATE TEMP TABLE s6_chunk ON COMMIT DROP AS SELECT jsonb_build_array(
 jsonb_build_object('rowNumber',1,'trackingNumber','TRACK-RC-1','shipmentId','00006410-0000-4000-8000-000000000001','tenantId','00000100-0000-0000-0000-000000000001',
  'matchStatus','AUTO_MATCHED','discrepancies','[]'::jsonb,'expectedFeeVnd','19000','actualFeeVnd','19000','feeDifferenceVnd','0','expectedCodVnd','230000',
  'collectedCodVnd','230000','remittedCodVnd','211000','codDifferenceVnd','0','withheldFreightVnd','19000','remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',500,'raw','{}'::jsonb),
 jsonb_build_object('rowNumber',2,'trackingNumber','NOPE','shipmentId','','tenantId','','matchStatus','NOT_FOUND','discrepancies','["NOT_FOUND"]'::jsonb,
  'expectedFeeVnd','0','actualFeeVnd','19000','feeDifferenceVnd','19000','expectedCodVnd','0','collectedCodVnd','5000','remittedCodVnd','-14000','codDifferenceVnd','',
  'withheldFreightVnd','19000','remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',0,'raw','{}'::jsonb)) AS records;
SELECT orca_test_assert(orca_recon_store_chunk((SELECT id FROM s6_recon WHERE name='first'),1,(SELECT records FROM s6_chunk))=2,'S6 recon worker stores a chunk and advances the checkpoint');
SELECT orca_test_assert(orca_recon_store_chunk((SELECT id FROM s6_recon WHERE name='first'),1,(SELECT records FROM s6_chunk))=2,'S6 recon replaying a stored chunk after a restart is a no-op');
SELECT orca_test_assert((SELECT count(*)=0 FROM orca_recon_next_batch()),'S6 recon a fully processed batch is no longer claimed');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=2 FROM reconciliation_records WHERE batch_id=(SELECT id FROM s6_recon WHERE name='first')),'S6 recon resume never duplicates a row');
SELECT orca_test_error($q$SELECT orca_recon_store_chunk((SELECT id FROM s6_recon WHERE name='first'),3,'[{}]'::jsonb)$q$,'42501','S6 recon chunk storage is worker-only');

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.read',true);
SELECT orca_test_assert((SELECT matched=1 AND exceptions=1 AND processed_rows=2 FROM orca_recon_batches(20,NULL) WHERE id=(SELECT id FROM s6_recon WHERE name='first')),'S6 recon batch totals show matched rows and exceptions');
SELECT orca_test_assert((SELECT count(*)=1 AND bool_and(tracking_number='NOPE') FROM orca_recon_batch_records((SELECT id FROM s6_recon WHERE name='first'),true,0,50)),'S6 recon exception view lists only unmatched or discrepant rows');
SELECT set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_assert((orca_recon_complete_batch((SELECT id FROM s6_recon WHERE name='first'))->>'creditedVnd')='230000','S6 recon completing the batch credits the matched parcel COD');
SELECT orca_test_error($q$SELECT orca_recon_complete_batch((SELECT id FROM s6_recon WHERE name='first'))$q$,'23505','S6 recon a locked batch cannot be completed again');
SELECT set_config('app.orca_action','reconciliation.create',true);
INSERT INTO s6_recon SELECT 'second',(orca_recon_create_batch('GHN','second.csv',convert_to('second-file','UTF8'),1)->>'batchId')::uuid;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),set_config('app.job_id','settlement-ingest',true),
 set_config('app.orca_action','reconciliation.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert(orca_recon_store_chunk((SELECT id FROM s6_recon WHERE name='second'),1,(SELECT jsonb_build_array(records->0) FROM s6_chunk))=1,'S6 recon a later batch may report the same parcel again');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_assert((SELECT (r->>'postedCount')='0' AND (r->>'skippedAlreadyCredited')='1' FROM (SELECT orca_recon_complete_batch((SELECT id FROM s6_recon WHERE name='second')) AS r) x),'S6 recon a parcel already credited by another batch is not credited again');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=1 AND sum(signed_amount_vnd)=230000 FROM seller_ledger_entries WHERE entry_type='COD_CREDIT' AND source_type='RECONCILIATION_POSTING'),'S6 recon exactly one COD_CREDIT ledger entry per parcel');
SELECT orca_test_assert((SELECT count(*)=1 FROM reconciliation_postings WHERE shipment_id='00006410-0000-4000-8000-000000000001' AND effect_kind='COD_CREDIT'),'S6 recon exactly one posting per parcel');
SELECT orca_test_assert((SELECT status::text='COMPLETED' AND completed_by_platform_user_id='00000300-0000-0000-0000-000000000005' FROM reconciliation_batches WHERE id=(SELECT id FROM s6_recon WHERE name='first')),'S6 recon completion records the Accountant who locked the batch');
SELECT orca_test_error($q$UPDATE reconciliation_batch_files SET sha256='x'$q$,'23514','S6 recon uploaded files are immutable');
ROLLBACK;
