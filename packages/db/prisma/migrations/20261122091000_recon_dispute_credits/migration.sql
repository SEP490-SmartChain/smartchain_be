BEGIN;
CREATE TABLE carrier_cod_resolutions (
 record_id uuid PRIMARY KEY REFERENCES reconciliation_records(id) ON DELETE RESTRICT,
 dispute_id uuid NOT NULL REFERENCES carrier_disputes(id) ON DELETE RESTRICT,
 amount_vnd numeric(20,0) NOT NULL CHECK(amount_vnd>=0),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE carrier_cod_resolutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE carrier_cod_resolutions FORCE ROW LEVEL SECURITY;
CREATE TRIGGER orca_append_only BEFORE UPDATE OR DELETE ON carrier_cod_resolutions FOR EACH ROW EXECUTE FUNCTION orca_append_only();
-- Retain the existing transition validator behind a gateway that also posts funded COD.
ALTER FUNCTION orca_recon_update_dispute(uuid,integer,text,text,numeric,text) RENAME TO orca_recon_update_dispute_before_funding;
REVOKE ALL ON FUNCTION orca_recon_update_dispute_before_funding(uuid,integer,text,text,numeric,text) FROM PUBLIC,app_user,orca_worker_app;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
 REVOKE ALL ON FUNCTION orca_recon_update_dispute_before_funding(uuid,integer,text,text,numeric,text) FROM orca_app;
END IF; END $$;

CREATE FUNCTION orca_recon_update_dispute(p_id uuid,p_version integer,p_status text,p_external text,p_amount numeric,p_note text,p_cod_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE batch uuid; result jsonb; rec record; posting uuid; agreed numeric; n integer; total numeric:=0;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.update' THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501'; END IF;
 SELECT batch_id INTO batch FROM public.carrier_disputes WHERE id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'DISPUTE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 PERFORM 1 FROM public.reconciliation_batches WHERE id=batch FOR UPDATE;
 -- Batch before shipment locks: same order as completion, preventing cross-batch double credit.
 FOR rec IN SELECT DISTINCT r.shipment_id FROM public.carrier_dispute_records d
  JOIN public.reconciliation_records r ON r.id=d.record_id WHERE d.dispute_id=p_id AND r.shipment_id IS NOT NULL
  ORDER BY r.shipment_id LOOP
  PERFORM 1 FROM public.shipments WHERE id=rec.shipment_id FOR UPDATE;
 END LOOP;
 result:=public.orca_recon_update_dispute_before_funding(p_id,p_version,p_status,p_external,p_amount,p_note);
 IF p_status IS DISTINCT FROM 'RESOLVED' THEN RETURN result; END IF;
 SELECT count(*) INTO n FROM public.carrier_dispute_records d JOIN public.reconciliation_records r ON r.id=d.record_id
 WHERE d.dispute_id=p_id AND r.expected_cod_amount>0 AND r.shipment_id IS NOT NULL
  AND r.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED')
  AND r.raw_data->>'status' IS DISTINCT FROM 'RETURNED'
  AND EXISTS(SELECT 1 FROM public.shipments s WHERE s.id=r.shipment_id AND s.direction='OUTBOUND')
  AND r.discrepancy_types && ARRAY['COD_MISMATCH','COLLECTION_REMITTANCE_MISMATCH'];
 IF n=0 THEN RETURN result; END IF;
 IF jsonb_typeof(p_cod_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_cod_rows)<>n THEN
  RAISE EXCEPTION 'DISPUTE_COD_ALLOCATION_REQUIRED' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_cod_rows) x
  WHERE coalesce(x->>'amountVnd','') !~ '^(0|[1-9][0-9]{0,17})$' OR coalesce(x->>'rowNumber','') !~ '^[1-9][0-9]{0,8}$')
  OR (SELECT count(DISTINCT x->>'rowNumber') FROM jsonb_array_elements(p_cod_rows) x)<>n THEN
  RAISE EXCEPTION 'DISPUTE_COD_ALLOCATION_REQUIRED' USING ERRCODE='23514'; END IF;
 FOR rec IN SELECT r.* FROM public.carrier_dispute_records d JOIN public.reconciliation_records r ON r.id=d.record_id
  WHERE d.dispute_id=p_id AND r.expected_cod_amount>0 AND r.shipment_id IS NOT NULL
   AND r.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED')
   AND r.raw_data->>'status' IS DISTINCT FROM 'RETURNED'
  AND EXISTS(SELECT 1 FROM public.shipments s WHERE s.id=r.shipment_id AND s.direction='OUTBOUND')
  AND r.discrepancy_types && ARRAY['COD_MISMATCH','COLLECTION_REMITTANCE_MISMATCH'] ORDER BY r.shipment_id LOOP
  SELECT (x->>'amountVnd')::numeric INTO agreed FROM jsonb_array_elements(p_cod_rows) x WHERE (x->>'rowNumber')::integer=rec.row_number;
  IF agreed IS NULL THEN RAISE EXCEPTION 'DISPUTE_COD_ALLOCATION_REQUIRED' USING ERRCODE='23514'; END IF;
  total:=total+agreed;
  INSERT INTO public.carrier_cod_resolutions(record_id,dispute_id,amount_vnd) VALUES(rec.id,p_id,agreed);
  IF EXISTS(SELECT 1 FROM public.reconciliation_postings WHERE shipment_id=rec.shipment_id AND effect_kind='COD_CREDIT' AND effect_version=1) THEN
   CONTINUE;
  END IF;
  PERFORM public.orca_recon_require_funding(batch,greatest(agreed-coalesce(rec.withheld_purchase_fee_vnd,0),0));
  UPDATE public.reconciliation_records SET verified_at=now(),updated_at=now() WHERE id=rec.id;
  posting:=gen_random_uuid();
  INSERT INTO public.reconciliation_postings(id,tenant_id,shipment_id,reconciliation_record_id,effect_kind,effect_version,amount_vnd,remittance_basis,withheld_freight_vnd)
  VALUES(posting,rec.tenant_id,rec.shipment_id,rec.id,'COD_CREDIT',1,rec.expected_cod_amount,
   coalesce(rec.remittance_basis,'NET_OF_FREIGHT')::public."RemittanceBasis",coalesce(rec.withheld_purchase_fee_vnd,0));
  INSERT INTO public.seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,source_id,component_key,effective_at,posted_at,evidence_ref)
  VALUES(gen_random_uuid(),rec.tenant_id,'OPERATING','COD_CREDIT',rec.expected_cod_amount,'RECONCILIATION_POSTING',posting,'COD',now(),now(),'dispute:'||p_id);
  IF agreed<>rec.expected_cod_amount THEN
   INSERT INTO public.seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,source_id,component_key,effective_at,posted_at,evidence_ref)
   VALUES(gen_random_uuid(),rec.tenant_id,'OPERATING','ADJUST',agreed-rec.expected_cod_amount,'CARRIER_DISPUTE',rec.id,'COD_RESOLUTION',now(),now(),'dispute:'||p_id);
  END IF;
 END LOOP;
 IF total>p_amount THEN RAISE EXCEPTION 'DISPUTE_COD_ALLOCATION_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN result;
END $$;

-- Existing clients can still resolve freight-only/unknown-waybill disputes. COD requires allocations.
CREATE FUNCTION orca_recon_update_dispute(p_id uuid,p_version integer,p_status text,p_external text,p_amount numeric,p_note text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_recon_update_dispute(p_id,p_version,p_status,p_external,p_amount,p_note,NULL::jsonb)
$$;
DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['orca_recon_update_dispute(uuid,integer,text,text,numeric,text)',
  'orca_recon_update_dispute(uuid,integer,text,text,numeric,text,jsonb)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,r); END IF;
  END LOOP;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION orca_recon_dispute_detail(p_dispute_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.read' THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 SELECT jsonb_build_object('id',d.id,'code',d.code,'carrierCode',(SELECT c.code FROM public.carriers c WHERE c.id=d.carrier_id),
   'batchId',d.batch_id,'status',d.status,'claimedAmountVnd',d.claimed_amount_vnd::bigint::text,
   'resolvedAmountVnd',d.resolved_amount_vnd::bigint::text,'externalTicketRef',d.external_ticket_ref,'version',d.version,
   'createdAt',to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'updatedAt',to_char(d.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'items',coalesce((SELECT jsonb_agg(jsonb_build_object('rowNumber',r.row_number,
     'trackingNumber',r.tracking_number,'matchStatus',r.match_status,'discrepancies',to_jsonb(r.discrepancy_types),
     'claimedAmountVnd',x.claimed_amount_vnd::bigint::text,
     'resolvedCodVnd',(SELECT c.amount_vnd::text FROM public.carrier_cod_resolutions c WHERE c.record_id=r.id),
     'codResolutionRequired',r.expected_cod_amount>0 AND r.shipment_id IS NOT NULL AND r.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED')
      AND r.raw_data->>'status' IS DISTINCT FROM 'RETURNED'
      AND EXISTS(SELECT 1 FROM public.shipments s WHERE s.id=r.shipment_id AND s.direction='OUTBOUND')
      AND r.discrepancy_types && ARRAY['COD_MISMATCH','COLLECTION_REMITTANCE_MISMATCH']) ORDER BY r.row_number)
    FROM public.carrier_dispute_records x JOIN public.reconciliation_records r ON r.id=x.record_id WHERE x.dispute_id=d.id),'[]'::jsonb),
   'events',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',e.kind,'fromStatus',e.from_status,'toStatus',e.to_status,
     'note',e.note,'createdAt',to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY e.created_at,e.id)
    FROM public.carrier_dispute_events e WHERE e.dispute_id=d.id),'[]'::jsonb))
  INTO result FROM public.carrier_disputes d WHERE d.id=p_dispute_id;
 IF result IS NULL THEN RAISE EXCEPTION 'DISPUTE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 RETURN result;
END $$;


COMMIT;
