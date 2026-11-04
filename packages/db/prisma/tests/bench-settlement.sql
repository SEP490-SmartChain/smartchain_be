-- SS-1294 / NFR-11: opt-in database-side benchmark of settlement ingestion (synthetic rows only).
-- Run by run-postgres.sh when ORCA_RECON_BENCH_ROWS is set; never part of the default suite.
-- Measures orca_recon_store_chunk with 1,000-row chunks under the worker role; the TypeScript
-- read/classify stage is measured separately by scripts/settlement-benchmark.ts.
\set ON_ERROR_STOP 1
SELECT set_config('orca.bench_rows', :'rows', false);
INSERT INTO reconciliation_batches(id,carrier_id,file_path,file_name,total_rows,processed_rows,status,ownership_scope,
  uploaded_by_platform_user_id,file_checksum,checkpoint_row,checkpoint_byte,file_bytes,file_ready,updated_at)
 VALUES('00009900-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001',
  'reconciliation-settlements/00009900-0000-4000-8000-000000000001.csv','bench.csv',
  current_setting('orca.bench_rows')::integer,0,'PROCESSING','PLATFORM','00000300-0000-0000-0000-000000000005',repeat('b',64),0,0,
  current_setting('orca.bench_rows')::bigint*100,true,now());

SET SESSION AUTHORIZATION orca_worker_app;
DO $bench$
DECLARE total integer:=current_setting('orca.bench_rows')::integer; chunk integer:=1000; from_row integer:=1;
 started timestamptz:=clock_timestamp(); records jsonb; stored integer;
BEGIN
 PERFORM set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','reconciliation_ingest',true),
  set_config('app.job_id','bench',true),set_config('app.orca_action','reconciliation.update',true),
  set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
 WHILE from_row<=total LOOP
  SELECT jsonb_agg(jsonb_build_object('rowNumber',g,'trackingNumber','BENCH-'||g,'shipmentId','','tenantId','',
    'matchStatus','NOT_FOUND','discrepancies','["NOT_FOUND"]'::jsonb,'expectedFeeVnd','0','actualFeeVnd','19000',
    'feeDifferenceVnd','19000','expectedCodVnd','0','collectedCodVnd','230000','remittedCodVnd','211000','codDifferenceVnd','',
    'withheldFreightVnd','19000','remittanceBasis','NET_OF_FREIGHT','expectedChargeableWeightG',0,
    'raw',jsonb_build_object('rowNumber',g,'waybill','BENCH-'||g)) ORDER BY g)
   INTO records FROM generate_series(from_row,least(total,from_row+chunk-1)) g;
  stored:=orca_recon_store_chunk('00009900-0000-4000-8000-000000000001',from_row,(from_row-1)::bigint*100,
   least(total,from_row+chunk-1)::bigint*100,records);
  from_row:=stored+1;
 END LOOP;
 RAISE NOTICE 'BENCH: % rows stored in % ms (database stage, % rows per chunk)',
  total,round(extract(epoch FROM clock_timestamp()-started)*1000),chunk;
END $bench$;
RESET SESSION AUTHORIZATION;
SELECT count(*) AS stored_rows,pg_size_pretty(pg_total_relation_size('reconciliation_records')) AS table_size
 FROM reconciliation_records WHERE batch_id='00009900-0000-4000-8000-000000000001';
