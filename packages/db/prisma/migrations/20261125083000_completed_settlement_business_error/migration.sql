-- Raised unique violations lose their message in Prisma even with CONSTRAINT metadata. Use a business exception for this explicit already-completed refusal.
BEGIN;
SET LOCAL lock_timeout='5s';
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
 IF b.status='COMPLETED' THEN RAISE EXCEPTION 'BATCH_ALREADY_COMPLETED' USING ERRCODE='P0001'; END IF;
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
 FOR rec IN SELECT r.id,r.tenant_id,r.shipment_id,r.actual_collected_cod_amount AS cod,r.remittance_basis,r.withheld_purchase_fee_vnd
   FROM public.reconciliation_records r
   WHERE r.batch_id=b.id AND r.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED') AND r.shipment_id IS NOT NULL
    AND NOT ('COD_MISMATCH'=ANY(r.discrepancy_types)) AND NOT ('COLLECTION_REMITTANCE_MISMATCH'=ANY(r.discrepancy_types))
    AND r.expected_cod_amount>0 AND r.actual_collected_cod_amount=r.expected_cod_amount
    AND r.raw_data->>'status' IS DISTINCT FROM 'RETURNED'
   ORDER BY r.row_number LOOP
  IF NOT EXISTS(SELECT 1 FROM public.reconciliation_postings WHERE shipment_id=rec.shipment_id AND effect_kind='COD_CREDIT' AND effect_version=1) THEN
   PERFORM public.orca_recon_require_funding(b.id,greatest(rec.cod-coalesce(rec.withheld_purchase_fee_vnd,0),0));
  END IF;
  UPDATE public.reconciliation_records SET verified_at=now(),updated_at=now() WHERE id=rec.id;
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
