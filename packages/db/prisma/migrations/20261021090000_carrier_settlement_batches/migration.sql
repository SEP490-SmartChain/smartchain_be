-- SS-1288 / UC-137–141, UC-125, BR-39: carrier settlement batches.
-- The Accountant uploads a settlement file; the worker reads it in bounded row chunks with a resumable
-- checkpoint and stores one record per row; the Accountant completes and locks the batch, which is
-- the owner-approved "verified remittance" (20/10/2026) and posts COD_CREDIT once per parcel.
-- All writes go through SECURITY DEFINER functions that re-check the caller's role or worker job.
BEGIN;

ALTER TABLE reconciliation_batches
  ADD COLUMN completed_at TIMESTAMPTZ(6),
  ADD COLUMN completed_by_platform_user_id UUID;
ALTER TABLE reconciliation_batches ADD CONSTRAINT reconciliation_batches_completed_by_fkey
  FOREIGN KEY (completed_by_platform_user_id) REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- One active batch per carrier file: re-uploading the same bytes is a duplicate, not a second effect.
CREATE UNIQUE INDEX reconciliation_batches_carrier_checksum_active_key
  ON reconciliation_batches(carrier_id, file_checksum) WHERE status <> 'CANCELLED' AND file_checksum IS NOT NULL;

CREATE TABLE "reconciliation_batch_files" (
    "batch_id" UUID NOT NULL,
    "content" BYTEA NOT NULL,
    "sha256" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "reconciliation_batch_files_pkey" PRIMARY KEY ("batch_id"),
    CONSTRAINT "reconciliation_batch_files_size_check" CHECK (octet_length("content") BETWEEN 1 AND 10485760)
);
ALTER TABLE "reconciliation_batch_files" ADD CONSTRAINT "reconciliation_batch_files_batch_id_fkey"
  FOREIGN KEY ("batch_id") REFERENCES "reconciliation_batches"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE reconciliation_batch_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE reconciliation_batch_files FORCE ROW LEVEL SECURITY;
CREATE TRIGGER orca_append_only BEFORE UPDATE OR DELETE ON reconciliation_batch_files
  FOR EACH ROW EXECUTE FUNCTION orca_append_only();

CREATE FUNCTION orca_recon_accountant() RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT session_user IN ('app_user','orca_app')
  AND current_setting('app.actor_scope',true)='PLATFORM'
  AND nullif(current_setting('app.platform_user',true),'') IS NOT NULL
  AND nullif(current_setting('app.seller_user',true),'') IS NULL
  AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']);
$$;
CREATE FUNCTION orca_recon_worker() RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app'
  AND current_setting('app.actor_scope',true)='SYSTEM'
  AND current_setting('app.system_job',true)='reconciliation_ingest'
  AND nullif(current_setting('app.job_id',true),'') IS NOT NULL
  AND nullif(current_setting('app.seller_user',true),'') IS NULL
  AND nullif(current_setting('app.platform_user',true),'') IS NULL;
$$;

-- UC-137: Accountant creates a batch for an already validated file (row count from the parser).
CREATE FUNCTION orca_recon_create_batch(p_carrier_code text, p_file_name text, p_content bytea, p_total_rows integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE carrier uuid; batch_id uuid:=gen_random_uuid(); checksum text; existing uuid;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.create'
  OR p_total_rows IS NULL OR p_total_rows<1 OR p_total_rows>200000 OR p_file_name IS NULL OR length(p_file_name) NOT BETWEEN 1 AND 200 THEN
  RAISE EXCEPTION 'Invalid settlement upload context' USING ERRCODE='42501';
 END IF;
 SELECT id INTO carrier FROM public.carriers WHERE code=upper(p_carrier_code);
 IF NOT FOUND THEN RAISE EXCEPTION 'CARRIER_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 checksum:=encode(sha256(p_content),'hex');
 SELECT id INTO existing FROM public.reconciliation_batches
  WHERE carrier_id=carrier AND file_checksum=checksum AND status<>'CANCELLED';
 IF FOUND THEN RETURN jsonb_build_object('batchId',existing,'duplicate',true); END IF;
 INSERT INTO public.reconciliation_batches(id,tenant_id,carrier_id,file_path,file_name,total_rows,processed_rows,status,
   ownership_scope,uploaded_by_platform_user_id,file_checksum,checkpoint_row,updated_at)
  VALUES(batch_id,NULL,carrier,'db:reconciliation_batch_files/'||batch_id,p_file_name,p_total_rows,0,'PROCESSING',
   'PLATFORM',nullif(current_setting('app.platform_user',true),'')::uuid,checksum,0,now());
 INSERT INTO public.reconciliation_batch_files(batch_id,content,sha256) VALUES(batch_id,p_content,checksum);
 RETURN jsonb_build_object('batchId',batch_id,'duplicate',false);
END $$;

-- UC-138: the worker claims the oldest unfinished batch and reads its file.
CREATE FUNCTION orca_recon_next_batch()
RETURNS TABLE(batch_id uuid, carrier_code text, checkpoint_row integer, total_rows integer, content bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_recon_worker() THEN RAISE EXCEPTION 'Invalid settlement worker context' USING ERRCODE='42501'; END IF;
 RETURN QUERY
  SELECT b.id,c.code,b.checkpoint_row,b.total_rows,f.content
  FROM public.reconciliation_batches b JOIN public.carriers c ON c.id=b.carrier_id
  JOIN public.reconciliation_batch_files f ON f.batch_id=b.id
  WHERE b.status='PROCESSING' AND b.checkpoint_row<b.total_rows
  ORDER BY b.created_at,b.id LIMIT 1;
END $$;

-- UC-139/140: expectations for the batch carrier's own shipments only (BR-39).
CREATE FUNCTION orca_recon_lookup(p_batch_id uuid, p_tracking_numbers text[])
RETURNS TABLE(tracking_number text, shipment_id uuid, tenant_id uuid, expected_cod_vnd text,
 expected_purchase_fee_vnd text, chargeable_weight_g integer, matches integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE carrier uuid;
BEGIN
 IF NOT public.orca_recon_worker() OR cardinality(p_tracking_numbers)>1000 THEN
  RAISE EXCEPTION 'Invalid settlement worker context' USING ERRCODE='42501';
 END IF;
 SELECT b.carrier_id INTO carrier FROM public.reconciliation_batches b WHERE b.id=p_batch_id AND b.status='PROCESSING';
 IF NOT FOUND THEN RAISE EXCEPTION 'BATCH_NOT_PROCESSING' USING ERRCODE='P0002'; END IF;
 RETURN QUERY
  SELECT t.tracking, min(s.id::text)::uuid, min(s.tenant_id::text)::uuid,
   coalesce(min(s.cod_amount_vnd),0)::text, coalesce(min(s.purchase_expected_fee_vnd),0)::text,
   coalesce(min(s.chargeable_weight_g),0), count(s.id)::integer
  FROM unnest(p_tracking_numbers) AS t(tracking)
  LEFT JOIN public.shipments s ON s.tracking_number=t.tracking AND s.carrier_id=carrier AND s.direction='OUTBOUND'
  GROUP BY t.tracking;
END $$;

-- UC-138: store one chunk; only the next contiguous chunk is accepted, so a crash resumes exactly.
CREATE FUNCTION orca_recon_store_chunk(p_batch_id uuid, p_from_row integer, p_records jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.reconciliation_batches%ROWTYPE; r jsonb; last_row integer;
BEGIN
 IF NOT public.orca_recon_worker() OR jsonb_typeof(p_records) IS DISTINCT FROM 'array'
  OR jsonb_array_length(p_records) NOT BETWEEN 1 AND 1000 THEN
  RAISE EXCEPTION 'Invalid settlement worker context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO b FROM public.reconciliation_batches WHERE id=p_batch_id FOR UPDATE;
 IF NOT FOUND OR b.status<>'PROCESSING' THEN RAISE EXCEPTION 'BATCH_NOT_PROCESSING' USING ERRCODE='P0002'; END IF;
 IF p_from_row<>b.checkpoint_row+1 THEN RETURN b.checkpoint_row; END IF;
 last_row:=p_from_row+jsonb_array_length(p_records)-1;
 IF last_row>b.total_rows THEN RAISE EXCEPTION 'CHUNK_OUT_OF_RANGE' USING ERRCODE='23514'; END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p_records) WITH ORDINALITY AS x(value,ord) ORDER BY ord LOOP
  IF (r->>'rowNumber')::integer NOT BETWEEN p_from_row AND last_row THEN
   RAISE EXCEPTION 'CHUNK_ROW_MISMATCH' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.reconciliation_records(id,tenant_id,batch_id,row_number,tracking_number,shipment_id,
    expected_fee,actual_fee,fee_difference,expected_cod_amount,actual_collected_cod_amount,actual_remitted_cod_amount,
    cod_difference,expected_chargeable_weight_g,match_status,discrepancy_types,raw_data,remittance_basis,
    withheld_purchase_fee_vnd,updated_at)
   VALUES(gen_random_uuid(),nullif(r->>'tenantId','')::uuid,p_batch_id,(r->>'rowNumber')::integer,r->>'trackingNumber',
    nullif(r->>'shipmentId','')::uuid,(r->>'expectedFeeVnd')::numeric,(r->>'actualFeeVnd')::numeric,(r->>'feeDifferenceVnd')::numeric,
    (r->>'expectedCodVnd')::numeric,nullif(r->>'collectedCodVnd','')::numeric,nullif(r->>'remittedCodVnd','')::numeric,
    nullif(r->>'codDifferenceVnd','')::numeric,(r->>'expectedChargeableWeightG')::integer,
    (r->>'matchStatus')::public."ReconciliationMatchStatus",
    ARRAY(SELECT jsonb_array_elements_text(r->'discrepancies')),r->'raw',r->>'remittanceBasis',
    nullif(r->>'withheldFreightVnd','')::numeric,now())
   ON CONFLICT (batch_id,row_number) DO NOTHING;
 END LOOP;
 UPDATE public.reconciliation_batches SET checkpoint_row=last_row,processed_rows=last_row,updated_at=now() WHERE id=p_batch_id;
 RETURN last_row;
END $$;

-- UC-141 + UC-125: the Accountant completes and locks a fully processed batch. Each matched DELIVERED
-- parcel whose gross COD equals the frozen expectation gets one COD_CREDIT; a parcel already credited
-- by another batch is skipped (BR-39). Mismatches stay as evidence for disputes (UC-143).
CREATE FUNCTION orca_recon_complete_batch(p_batch_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.reconciliation_batches%ROWTYPE; rec record; posting uuid; posted integer:=0; skipped integer:=0;
 credited numeric:=0; actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.update' THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO b FROM public.reconciliation_batches WHERE id=p_batch_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 IF b.status='COMPLETED' THEN RAISE EXCEPTION 'BATCH_ALREADY_COMPLETED' USING ERRCODE='23505'; END IF;
 IF b.status<>'PROCESSING' OR b.processed_rows<>b.total_rows OR b.total_rows<1 THEN
  RAISE EXCEPTION 'BATCH_NOT_READY' USING ERRCODE='23514';
 END IF;
 UPDATE public.reconciliation_records SET verified_at=now(),updated_at=now()
  WHERE batch_id=b.id AND match_status='AUTO_MATCHED' AND verified_at IS NULL;
 FOR rec IN SELECT r.id,r.tenant_id,r.shipment_id,r.actual_collected_cod_amount AS cod,r.remittance_basis,r.withheld_purchase_fee_vnd
   FROM public.reconciliation_records r
   WHERE r.batch_id=b.id AND r.match_status='AUTO_MATCHED' AND r.shipment_id IS NOT NULL
    AND NOT ('COD_MISMATCH'=ANY(r.discrepancy_types)) AND NOT ('COLLECTION_REMITTANCE_MISMATCH'=ANY(r.discrepancy_types))
    AND coalesce(r.actual_collected_cod_amount,0)>0
   ORDER BY r.row_number LOOP
  posting:=gen_random_uuid();
  INSERT INTO public.reconciliation_postings(id,tenant_id,shipment_id,reconciliation_record_id,effect_kind,effect_version,
    amount_vnd,remittance_basis,withheld_freight_vnd)
   VALUES(posting,rec.tenant_id,rec.shipment_id,rec.id,'COD_CREDIT',1,rec.cod,
    coalesce(rec.remittance_basis,'NET_OF_FREIGHT')::public."RemittanceBasis",coalesce(rec.withheld_purchase_fee_vnd,0))
   ON CONFLICT (shipment_id,effect_kind,effect_version) DO NOTHING;
  IF NOT FOUND THEN skipped:=skipped+1; CONTINUE; END IF;
  INSERT INTO public.seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,source_id,
    component_key,effective_at,posted_at,evidence_ref)
   VALUES(gen_random_uuid(),rec.tenant_id,'OPERATING','COD_CREDIT',rec.cod,'RECONCILIATION_POSTING',posting,'COD',now(),now(),
    'reconciliation:'||b.id||':'||rec.id);
  posted:=posted+1; credited:=credited+rec.cod;
 END LOOP;
 UPDATE public.reconciliation_batches SET status='COMPLETED',completed_at=now(),completed_by_platform_user_id=actor,updated_at=now()
  WHERE id=b.id;
 RETURN jsonb_build_object('batchId',b.id,'postedCount',posted,'skippedAlreadyCredited',skipped,'creditedVnd',trunc(credited)::bigint::text);
END $$;

-- UC-141/142 read models for the Accountant (Admin read is not exposed here).
CREATE FUNCTION orca_recon_batches(p_limit integer, p_before timestamptz)
RETURNS TABLE(id uuid, carrier_code text, file_name text, status text, total_rows integer, processed_rows integer,
 matched integer, exceptions integer, created_at timestamptz, completed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.read'
  OR p_limit NOT BETWEEN 1 AND 101 THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 RETURN QUERY
  SELECT b.id,c.code,b.file_name,b.status::text,b.total_rows,b.processed_rows,
   (SELECT count(*)::integer FROM public.reconciliation_records r WHERE r.batch_id=b.id AND r.match_status='AUTO_MATCHED' AND cardinality(r.discrepancy_types)=0),
   (SELECT count(*)::integer FROM public.reconciliation_records r WHERE r.batch_id=b.id AND (r.match_status<>'AUTO_MATCHED' OR cardinality(r.discrepancy_types)>0)),
   b.created_at,b.completed_at
  FROM public.reconciliation_batches b JOIN public.carriers c ON c.id=b.carrier_id
  WHERE b.ownership_scope='PLATFORM' AND (p_before IS NULL OR b.created_at<p_before)
  ORDER BY b.created_at DESC,b.id DESC LIMIT p_limit;
END $$;

CREATE FUNCTION orca_recon_batch_records(p_batch_id uuid, p_exceptions_only boolean, p_after_row integer, p_limit integer)
RETURNS TABLE(row_number integer, tracking_number text, match_status text, discrepancies text[], expected_fee_vnd text,
 actual_fee_vnd text, expected_cod_vnd text, collected_cod_vnd text, remitted_cod_vnd text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.read'
  OR p_limit NOT BETWEEN 1 AND 201 THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 RETURN QUERY
  SELECT r.row_number,r.tracking_number,r.match_status::text,r.discrepancy_types,r.expected_fee::bigint::text,
   r.actual_fee::bigint::text,r.expected_cod_amount::bigint::text,r.actual_collected_cod_amount::bigint::text,
   r.actual_remitted_cod_amount::bigint::text
  FROM public.reconciliation_records r
  WHERE r.batch_id=p_batch_id AND r.row_number>coalesce(p_after_row,0)
   AND (NOT p_exceptions_only OR r.match_status<>'AUTO_MATCHED' OR cardinality(r.discrepancy_types)>0)
  ORDER BY r.row_number LIMIT p_limit;
END $$;

DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['orca_recon_create_batch(text,text,bytea,integer)','orca_recon_complete_batch(uuid)',
   'orca_recon_batches(integer,timestamptz)','orca_recon_batch_records(uuid,boolean,integer,integer)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,r); END IF;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['orca_recon_next_batch()','orca_recon_lookup(uuid,text[])','orca_recon_store_chunk(uuid,integer,jsonb)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO orca_worker_app',f);
 END LOOP;
END $$;

COMMIT;
