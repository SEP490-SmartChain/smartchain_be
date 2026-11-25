-- UC-139/141, BR-39: compare the fee frozen at booking confirmation, falling back to
-- the prebooking quote for older shipments; freeze actual cost when the batch is locked.
-- Existing records keep a NULL source: do not relabel historical expectations retrospectively.
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE reconciliation_records ADD COLUMN expected_fee_source text
 CHECK (expected_fee_source IN ('CARRIER_CHARGED','PREBOOKING_QUOTE'));

-- Capture the source alongside a new match, without changing it on subsequent review updates.
CREATE FUNCTION orca_recon_fee_source() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='INSERT' OR NEW.shipment_id IS DISTINCT FROM OLD.shipment_id THEN
  NEW.expected_fee_source:=NULL;
  IF NEW.shipment_id IS NOT NULL THEN
   SELECT CASE WHEN s.carrier_charged_fee_vnd IS NOT NULL THEN 'CARRIER_CHARGED'
    ELSE 'PREBOOKING_QUOTE' END INTO NEW.expected_fee_source
   FROM public.shipments s WHERE s.id=NEW.shipment_id AND s.tenant_id=NEW.tenant_id;
  END IF;
 ELSE
  NEW.expected_fee_source:=OLD.expected_fee_source;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_recon_fee_source BEFORE INSERT OR UPDATE ON reconciliation_records
 FOR EACH ROW EXECUTE FUNCTION orca_recon_fee_source();
REVOKE ALL ON FUNCTION orca_recon_fee_source() FROM PUBLIC;

CREATE OR REPLACE FUNCTION orca_recon_lookup(p_batch_id uuid, p_tracking_numbers text[])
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
   coalesce(min(s.cod_amount_vnd),0)::text, coalesce(min(coalesce(s.carrier_charged_fee_vnd,s.purchase_expected_fee_vnd)),0)::text,
   coalesce(min(s.chargeable_weight_g),0), count(s.id)::integer
  FROM unnest(p_tracking_numbers) AS t(tracking)
  LEFT JOIN public.shipments s ON s.tracking_number=t.tracking AND s.carrier_id=carrier
  GROUP BY t.tracking;
END $$;

CREATE OR REPLACE FUNCTION orca_recon_manual_candidate(p_batch_id uuid, p_row_number integer, p_tracking_number text)
RETURNS TABLE(raw jsonb, match_status text, shipment_id uuid, tenant_id uuid, expected_cod_vnd text,
 expected_purchase_fee_vnd text, chargeable_weight_g integer, matches integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.reconciliation_batches%ROWTYPE; rec public.reconciliation_records%ROWTYPE;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.update'
  OR p_tracking_number IS NULL OR p_tracking_number !~ '^[A-Za-z0-9._-]{1,64}$' THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO b FROM public.reconciliation_batches WHERE id=p_batch_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 IF b.status<>'PROCESSING' THEN RAISE EXCEPTION 'BATCH_ALREADY_COMPLETED' USING ERRCODE='23505'; END IF;
 SELECT * INTO rec FROM public.reconciliation_records r WHERE r.batch_id=p_batch_id AND r.row_number=p_row_number;
 IF NOT FOUND THEN RAISE EXCEPTION 'RECORD_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 RETURN QUERY
  SELECT rec.raw_data, rec.match_status::text, min(s.id::text)::uuid, min(s.tenant_id::text)::uuid,
   coalesce(min(s.cod_amount_vnd),0)::text, coalesce(min(coalesce(s.carrier_charged_fee_vnd,s.purchase_expected_fee_vnd)),0)::text,
   coalesce(min(s.chargeable_weight_g),0), count(s.id)::integer
  FROM public.shipments s
  WHERE s.tracking_number=p_tracking_number AND s.carrier_id=b.carrier_id;
END $$;

CREATE OR REPLACE FUNCTION orca_recon_apply_manual_match(p_batch_id uuid, p_row_number integer, p_shipment_id uuid,
 p_record jsonb, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.reconciliation_batches%ROWTYPE; rec public.reconciliation_records%ROWTYPE;
 s public.shipments%ROWTYPE; actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.update'
  OR jsonb_typeof(p_record) IS DISTINCT FROM 'object' OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 3 AND 500 THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO b FROM public.reconciliation_batches WHERE id=p_batch_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 IF b.status<>'PROCESSING' THEN RAISE EXCEPTION 'BATCH_ALREADY_COMPLETED' USING ERRCODE='23505'; END IF;
 SELECT * INTO rec FROM public.reconciliation_records r WHERE r.batch_id=p_batch_id AND r.row_number=p_row_number FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'RECORD_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 IF rec.match_status NOT IN ('NOT_FOUND','AMBIGUOUS') THEN RAISE EXCEPTION 'RECORD_NOT_MATCHABLE' USING ERRCODE='23514'; END IF;
 SELECT * INTO s FROM public.shipments WHERE id=p_shipment_id AND carrier_id=b.carrier_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'SHIPMENT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 IF EXISTS(SELECT 1 FROM public.reconciliation_records x WHERE x.batch_id=p_batch_id AND x.shipment_id=s.id) THEN
  RAISE EXCEPTION 'SHIPMENT_ALREADY_IN_BATCH' USING ERRCODE='23505';
 END IF;
 IF (p_record->>'shipmentId')::uuid IS DISTINCT FROM s.id OR (p_record->>'tenantId')::uuid IS DISTINCT FROM s.tenant_id
  OR (p_record->>'rowNumber')::integer IS DISTINCT FROM p_row_number OR p_record->>'matchStatus' NOT IN ('AUTO_MATCHED','RETURN') THEN
  RAISE EXCEPTION 'Manual match does not match the selected shipment' USING ERRCODE='22023';
 END IF;
 UPDATE public.reconciliation_records SET tenant_id=s.tenant_id,shipment_id=s.id,
   expected_fee=(p_record->>'expectedFeeVnd')::numeric,actual_fee=(p_record->>'actualFeeVnd')::numeric,
   fee_difference=(p_record->>'feeDifferenceVnd')::numeric,expected_cod_amount=(p_record->>'expectedCodVnd')::numeric,
   actual_collected_cod_amount=nullif(p_record->>'collectedCodVnd','')::numeric,
   actual_remitted_cod_amount=nullif(p_record->>'remittedCodVnd','')::numeric,
   cod_difference=nullif(p_record->>'codDifferenceVnd','')::numeric,
   expected_chargeable_weight_g=(p_record->>'expectedChargeableWeightG')::integer,
   match_status='MANUALLY_MATCHED',discrepancy_types=ARRAY(SELECT jsonb_array_elements_text(p_record->'discrepancies')),
   remittance_basis=nullif(p_record->>'remittanceBasis',''),withheld_purchase_fee_vnd=nullif(p_record->>'withheldFreightVnd','')::numeric,
   updated_at=now()
  WHERE id=rec.id;
 INSERT INTO public.reconciliation_match_overrides(id,tenant_id,record_id,shipment_id,original_tracking_number,reason,
   matched_by_platform_user_id,matched_at,updated_at)
  VALUES(gen_random_uuid(),s.tenant_id,rec.id,s.id,rec.tracking_number,trim(p_reason),actor,now(),now());
 RETURN jsonb_build_object('rowNumber',p_row_number,'shipmentId',s.id,'matchStatus','MANUALLY_MATCHED',
  'discrepancies',p_record->'discrepancies');
END $$;

CREATE OR REPLACE FUNCTION orca_recon_complete_batch(p_batch_id uuid) RETURNS jsonb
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
 -- Lock in shipment order across batches; the row lock and NULL predicate make the first
 -- completed cost win even when different Accountants complete overlapping batches.
 FOR rec IN SELECT DISTINCT s.id FROM public.shipments s
   JOIN public.reconciliation_records r ON r.shipment_id=s.id AND r.tenant_id=s.tenant_id
   WHERE r.batch_id=b.id AND s.carrier_id=b.carrier_id
    AND r.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED','RETURN')
    AND r.actual_fee IS NOT NULL AND r.actual_fee>=0 AND r.actual_fee=trunc(r.actual_fee)
   ORDER BY s.id LOOP
  PERFORM 1 FROM public.shipments WHERE id=rec.id FOR UPDATE;
  UPDATE public.shipments s SET reconciled_cost_vnd=r.actual_fee,updated_at=now()
   FROM public.reconciliation_records r
   WHERE s.id=rec.id AND s.reconciled_cost_vnd IS NULL AND r.shipment_id=s.id
    AND r.tenant_id=s.tenant_id AND r.batch_id=b.id
    AND r.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED','RETURN')
    AND r.actual_fee IS NOT NULL AND r.actual_fee>=0 AND r.actual_fee=trunc(r.actual_fee);
 END LOOP;
 UPDATE public.reconciliation_records SET verified_at=now(),updated_at=now()
  WHERE batch_id=b.id AND match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED') AND verified_at IS NULL;
 FOR rec IN SELECT r.id,r.tenant_id,r.shipment_id,r.actual_collected_cod_amount AS cod,r.remittance_basis,r.withheld_purchase_fee_vnd
   FROM public.reconciliation_records r
   WHERE r.batch_id=b.id AND r.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED') AND r.shipment_id IS NOT NULL
    AND NOT ('COD_MISMATCH'=ANY(r.discrepancy_types)) AND NOT ('COLLECTION_REMITTANCE_MISMATCH'=ANY(r.discrepancy_types))
    AND r.expected_cod_amount>0 AND r.actual_collected_cod_amount=r.expected_cod_amount
    AND r.raw_data->>'status' IS DISTINCT FROM 'RETURNED'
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

COMMIT;
