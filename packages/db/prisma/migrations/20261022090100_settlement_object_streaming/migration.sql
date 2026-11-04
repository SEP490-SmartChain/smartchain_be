-- SS-1288 / NFR-11: settlement files live in private object storage and the worker reads them in
-- bounded byte ranges. The resumable checkpoint is (row, byte); rows that fail validation are stored
-- as INVALID evidence instead of rejecting the whole file. Replaces the SP6 in-database file table.
BEGIN;

DROP FUNCTION IF EXISTS orca_recon_create_batch(text,text,bytea,integer);
DROP FUNCTION IF EXISTS orca_recon_next_batch();
DROP FUNCTION IF EXISTS orca_recon_store_chunk(uuid,integer,jsonb);
DROP TABLE IF EXISTS reconciliation_batch_files;

ALTER TABLE reconciliation_batches
  ADD COLUMN checkpoint_byte BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN file_bytes BIGINT,
  ADD COLUMN file_ready BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE reconciliation_batches ADD CONSTRAINT reconciliation_batches_checkpoint_byte_check
  CHECK (checkpoint_byte >= 0 AND (file_bytes IS NULL OR checkpoint_byte <= file_bytes));
-- A waybill counts once per batch; a repeated row is kept as INVALID evidence (DUPLICATE_WAYBILL).
CREATE UNIQUE INDEX reconciliation_records_batch_tracking_key
  ON reconciliation_records(batch_id, tracking_number) WHERE match_status <> 'INVALID';

-- UC-137: the API validated the header and counted rows; the object is stored after this call and
-- marked ready, so the worker never claims a batch whose file is not in storage yet.
CREATE FUNCTION orca_recon_create_batch(p_carrier_code text, p_file_name text, p_checksum text,
  p_total_rows integer, p_data_start_byte bigint, p_file_bytes bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE carrier uuid; batch_id uuid:=gen_random_uuid(); existing public.reconciliation_batches%ROWTYPE;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.create'
  OR p_total_rows IS NULL OR p_total_rows<1 OR p_total_rows>2000000
  OR p_file_bytes IS NULL OR p_file_bytes<1 OR p_data_start_byte IS NULL OR p_data_start_byte<1 OR p_data_start_byte>p_file_bytes
  OR p_checksum !~ '^[a-f0-9]{64}$' OR p_file_name IS NULL OR length(p_file_name) NOT BETWEEN 1 AND 200 THEN
  RAISE EXCEPTION 'Invalid settlement upload context' USING ERRCODE='42501';
 END IF;
 SELECT id INTO carrier FROM public.carriers WHERE code=upper(p_carrier_code);
 IF NOT FOUND THEN RAISE EXCEPTION 'CARRIER_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 SELECT * INTO existing FROM public.reconciliation_batches
  WHERE carrier_id=carrier AND file_checksum=p_checksum AND status<>'CANCELLED';
 IF FOUND THEN
  RETURN jsonb_build_object('batchId',existing.id,'duplicate',true,'fileReady',existing.file_ready,
   'fileKey','reconciliation-settlements/'||existing.id||'.csv');
 END IF;
 INSERT INTO public.reconciliation_batches(id,tenant_id,carrier_id,file_path,file_name,total_rows,processed_rows,status,
   ownership_scope,uploaded_by_platform_user_id,file_checksum,checkpoint_row,checkpoint_byte,file_bytes,file_ready,updated_at)
  VALUES(batch_id,NULL,carrier,'reconciliation-settlements/'||batch_id||'.csv',p_file_name,p_total_rows,0,'PROCESSING',
   'PLATFORM',nullif(current_setting('app.platform_user',true),'')::uuid,p_checksum,0,p_data_start_byte,p_file_bytes,false,now());
 RETURN jsonb_build_object('batchId',batch_id,'duplicate',false,'fileReady',false,
  'fileKey','reconciliation-settlements/'||batch_id||'.csv');
END $$;

CREATE FUNCTION orca_recon_mark_file_ready(p_batch_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.create' THEN
  RAISE EXCEPTION 'Invalid settlement upload context' USING ERRCODE='42501';
 END IF;
 UPDATE public.reconciliation_batches SET file_ready=true,updated_at=now()
  WHERE id=p_batch_id AND status='PROCESSING';
 IF NOT FOUND THEN RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 RETURN true;
END $$;

-- UC-138: the worker claims the oldest ready batch with rows left; only metadata, never file bytes.
CREATE FUNCTION orca_recon_next_batch()
RETURNS TABLE(batch_id uuid, carrier_code text, file_key text, checkpoint_row integer, checkpoint_byte bigint,
 total_rows integer, file_bytes bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_recon_worker() THEN RAISE EXCEPTION 'Invalid settlement worker context' USING ERRCODE='42501'; END IF;
 RETURN QUERY
  SELECT b.id,c.code,b.file_path,b.checkpoint_row,b.checkpoint_byte,b.total_rows,b.file_bytes
  FROM public.reconciliation_batches b JOIN public.carriers c ON c.id=b.carrier_id
  WHERE b.status='PROCESSING' AND b.file_ready AND b.checkpoint_row<b.total_rows
  ORDER BY b.created_at,b.id LIMIT 1;
END $$;

-- UC-138: store the next contiguous chunk and advance (row, byte) together. A replayed or out-of-order
-- chunk is ignored and the current checkpoint returned, so a restarted worker never duplicates rows.
CREATE FUNCTION orca_recon_store_chunk(p_batch_id uuid, p_from_row integer, p_from_byte bigint,
  p_next_byte bigint, p_records jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.reconciliation_batches%ROWTYPE; r jsonb; last_row integer; status_text text; duplicate boolean;
BEGIN
 IF NOT public.orca_recon_worker() OR jsonb_typeof(p_records) IS DISTINCT FROM 'array'
  OR jsonb_array_length(p_records) NOT BETWEEN 1 AND 5000 THEN
  RAISE EXCEPTION 'Invalid settlement worker context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO b FROM public.reconciliation_batches WHERE id=p_batch_id FOR UPDATE;
 IF NOT FOUND OR b.status<>'PROCESSING' THEN RAISE EXCEPTION 'BATCH_NOT_PROCESSING' USING ERRCODE='P0002'; END IF;
 IF p_from_row<>b.checkpoint_row+1 OR p_from_byte<>b.checkpoint_byte THEN RETURN b.checkpoint_row; END IF;
 last_row:=p_from_row+jsonb_array_length(p_records)-1;
 IF last_row>b.total_rows OR p_next_byte<=p_from_byte OR p_next_byte>b.file_bytes THEN
  RAISE EXCEPTION 'CHUNK_OUT_OF_RANGE' USING ERRCODE='23514';
 END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p_records) WITH ORDINALITY AS x(value,ord) ORDER BY ord LOOP
  IF (r->>'rowNumber')::integer NOT BETWEEN p_from_row AND last_row THEN
   RAISE EXCEPTION 'CHUNK_ROW_MISMATCH' USING ERRCODE='23514';
  END IF;
  status_text:=r->>'matchStatus';
  duplicate:=status_text<>'INVALID' AND EXISTS(SELECT 1 FROM public.reconciliation_records x
   WHERE x.batch_id=p_batch_id AND x.tracking_number=r->>'trackingNumber' AND x.match_status<>'INVALID');
  INSERT INTO public.reconciliation_records(id,tenant_id,batch_id,row_number,tracking_number,shipment_id,
    expected_fee,actual_fee,fee_difference,expected_cod_amount,actual_collected_cod_amount,actual_remitted_cod_amount,
    cod_difference,expected_chargeable_weight_g,match_status,discrepancy_types,raw_data,remittance_basis,
    withheld_purchase_fee_vnd,updated_at)
   VALUES(gen_random_uuid(),
    CASE WHEN duplicate THEN NULL ELSE nullif(r->>'tenantId','')::uuid END,p_batch_id,(r->>'rowNumber')::integer,
    left(coalesce(r->>'trackingNumber',''),64),
    CASE WHEN duplicate THEN NULL ELSE nullif(r->>'shipmentId','')::uuid END,
    coalesce(nullif(r->>'expectedFeeVnd','')::numeric,0),coalesce(nullif(r->>'actualFeeVnd','')::numeric,0),
    coalesce(nullif(r->>'feeDifferenceVnd','')::numeric,0),coalesce(nullif(r->>'expectedCodVnd','')::numeric,0),
    nullif(r->>'collectedCodVnd','')::numeric,nullif(r->>'remittedCodVnd','')::numeric,
    nullif(r->>'codDifferenceVnd','')::numeric,coalesce((r->>'expectedChargeableWeightG')::integer,0),
    (CASE WHEN duplicate THEN 'INVALID' ELSE status_text END)::public."ReconciliationMatchStatus",
    CASE WHEN duplicate THEN ARRAY['DUPLICATE_WAYBILL'] ELSE ARRAY(SELECT jsonb_array_elements_text(r->'discrepancies')) END,
    r->'raw',nullif(r->>'remittanceBasis',''),nullif(r->>'withheldFreightVnd','')::numeric,now())
   ON CONFLICT (batch_id,row_number) DO NOTHING;
 END LOOP;
 UPDATE public.reconciliation_batches SET checkpoint_row=last_row,processed_rows=last_row,checkpoint_byte=p_next_byte,updated_at=now()
  WHERE id=p_batch_id;
 RETURN last_row;
END $$;

DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['orca_recon_create_batch(text,text,text,integer,bigint,bigint)','orca_recon_mark_file_ready(uuid)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,r); END IF;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['orca_recon_next_batch()','orca_recon_store_chunk(uuid,integer,bigint,bigint,jsonb)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO orca_worker_app',f);
 END LOOP;
END $$;

COMMIT;
