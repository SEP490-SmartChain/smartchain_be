-- UC-125/130/140/143, BR-39/60. Bank evidence and reviewed weekly payout.
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE payout_statements ADD COLUMN pending_recon_batch_count integer NOT NULL DEFAULT 0 CHECK(pending_recon_batch_count>=0);
ALTER TABLE payout_transfers ADD COLUMN is_late boolean NOT NULL DEFAULT false;
ALTER TABLE reconciliation_batches ADD COLUMN verified_remittance_used_vnd numeric(20,0) NOT NULL DEFAULT 0 CHECK(verified_remittance_used_vnd>=0);
UPDATE reconciliation_batches b SET verified_remittance_used_vnd=coalesce((SELECT sum(greatest(p.amount_vnd-p.withheld_freight_vnd,0))
 FROM reconciliation_postings p JOIN reconciliation_records r ON r.id=p.reconciliation_record_id
 WHERE r.batch_id=b.id AND p.effect_kind='COD_CREDIT' AND p.effect_version=1),0);

CREATE TABLE reconciliation_batch_remittances (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 batch_id uuid NOT NULL REFERENCES reconciliation_batches(id) ON DELETE RESTRICT,
 bank_source_namespace text NOT NULL CHECK(bank_source_namespace='ORCA_MANUAL_BANK'),
 bank_reference text NOT NULL CHECK(length(trim(bank_reference)) BETWEEN 1 AND 100),
 amount_vnd numeric(20,0) NOT NULL CHECK(amount_vnd>0),
 received_at timestamptz NOT NULL,
 evidence_ref text NOT NULL CHECK(length(trim(evidence_ref)) BETWEEN 3 AND 500),
 verified_by_platform_user_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(bank_source_namespace,bank_reference)
);
CREATE INDEX recon_remittances_batch_idx ON reconciliation_batch_remittances(batch_id);
ALTER TABLE reconciliation_batch_remittances ENABLE ROW LEVEL SECURITY;
ALTER TABLE reconciliation_batch_remittances FORCE ROW LEVEL SECURITY;
CREATE TRIGGER orca_append_only BEFORE UPDATE OR DELETE ON reconciliation_batch_remittances
 FOR EACH ROW EXECUTE FUNCTION orca_append_only();

-- No direct application DML: the gateway binds the verifier and serializes evidence with completion.
CREATE FUNCTION orca_recon_link_remittance(p_batch uuid,p_reference text,p_amount numeric,p_received timestamptz,p_evidence text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE old public.reconciliation_batch_remittances; b public.reconciliation_batches;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.update' THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501'; END IF;
 IF p_reference IS NULL OR length(trim(p_reference)) NOT BETWEEN 1 AND 100 OR p_amount IS NULL OR p_amount<=0
  OR p_amount<>trunc(p_amount) OR p_received IS NULL OR p_received>now() OR p_evidence IS NULL
  OR length(trim(p_evidence)) NOT BETWEEN 3 AND 500 THEN
  RAISE EXCEPTION 'REMITTANCE_INVALID' USING ERRCODE='23514'; END IF;
 SELECT * INTO b FROM public.reconciliation_batches WHERE id=p_batch FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bank-remittance:'||trim(p_reference),0));
 SELECT * INTO old FROM public.reconciliation_batch_remittances WHERE bank_source_namespace='ORCA_MANUAL_BANK' AND bank_reference=trim(p_reference);
 IF FOUND THEN
  IF old.batch_id=p_batch AND old.amount_vnd=p_amount AND old.received_at=p_received AND old.evidence_ref=trim(p_evidence) THEN
   RETURN jsonb_build_object('id',old.id,'isReplay',true); END IF;
  RAISE EXCEPTION 'REMITTANCE_REFERENCE_CONFLICT' USING ERRCODE='23505';
 END IF;
 INSERT INTO public.reconciliation_batch_remittances(batch_id,bank_source_namespace,bank_reference,amount_vnd,received_at,evidence_ref,verified_by_platform_user_id)
 VALUES(p_batch,'ORCA_MANUAL_BANK',trim(p_reference),p_amount,p_received,trim(p_evidence),nullif(current_setting('app.platform_user',true),'')::uuid)
 RETURNING * INTO old;
 INSERT INTO public.outbox_events(id,owner_scope,aggregate_type,aggregate_id,type,schema_version,payload,updated_at)
 VALUES(gen_random_uuid(),'PLATFORM','reconciliation_batch',p_batch,'reconciliation.remittance_verified',1,
  jsonb_build_object('version','1.0','batchId',p_batch,'remittanceId',old.id,'actorId',old.verified_by_platform_user_id),now());
 RETURN jsonb_build_object('id',old.id,'isReplay',false);
END $$;

-- Include all committed postings: later dispute resolutions must not reuse already spent evidence.
CREATE FUNCTION orca_recon_require_funding(p_batch uuid,p_additional numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE funded numeric; used numeric;
BEGIN
 SELECT coalesce(sum(amount_vnd),0) INTO funded FROM public.reconciliation_batch_remittances WHERE batch_id=p_batch;
 SELECT verified_remittance_used_vnd INTO used FROM public.reconciliation_batches WHERE id=p_batch;
 IF used+p_additional>funded THEN RAISE EXCEPTION 'REMITTANCE_NOT_VERIFIED' USING ERRCODE='23514'; END IF;
END $$;
REVOKE ALL ON FUNCTION orca_recon_require_funding(uuid,numeric) FROM PUBLIC;

CREATE FUNCTION orca_payout_pending_recon(seller uuid,cutoff timestamptz) RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_payout_worker_scope(seller) OR current_setting('app.system_job',true) IS DISTINCT FROM 'billing_payout' THEN
  RAISE EXCEPTION 'Scoped payout generation required' USING ERRCODE='42501'; END IF;
 RETURN (SELECT count(DISTINCT b.id)::integer FROM public.reconciliation_batches b
  JOIN public.reconciliation_records r ON r.batch_id=b.id
  WHERE b.status='PROCESSING' AND b.created_at<cutoff AND r.tenant_id=seller);
END $$;
REVOKE ALL ON FUNCTION orca_payout_pending_recon(uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_payout_pending_recon(uuid,timestamptz) TO orca_worker_app;

DO $$ DECLARE r text; BEGIN
 REVOKE ALL ON FUNCTION orca_recon_link_remittance(uuid,text,numeric,timestamptz,text) FROM PUBLIC;
 FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION orca_recon_link_remittance(uuid,text,numeric,timestamptz,text) TO %I',r);
  END IF;
 END LOOP;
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


CREATE OR REPLACE FUNCTION orca_payout_pending(seller uuid,cutoff timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_payout_worker_scope(seller) OR current_setting('app.system_job',true) IS DISTINCT FROM 'billing_payout' THEN
  RAISE EXCEPTION 'Scoped payout generation required' USING ERRCODE='42501'; END IF;
 RETURN EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.tenant_id=seller AND e.created_at<cutoff AND e.status<>'PUBLISHED'
   AND (e.type IN ('billing.service_requested','ledger.credit_requested') OR (e.type='inbound.cartons_confirmed'
    AND EXISTS(SELECT 1 FROM public.receipt_carton_confirmations c WHERE c.source_event_id=e.id AND c.actual_carton_count>0))))
  OR EXISTS(SELECT 1 FROM public.claims c WHERE c.tenant_id=seller AND c.status='APPROVED' AND c.updated_at<cutoff AND c.approved_amount_vnd>0);
END $$;

CREATE OR REPLACE FUNCTION orca_payout_snapshot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN

 IF TG_OP='UPDATE' AND OLD.cutoff_at IS NOT NULL AND OLD.status='SENT' AND NEW.status='SENT'
  AND NEW.version=OLD.version+1
  AND (to_jsonb(NEW)-ARRAY['version','updated_at']) IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','updated_at'])
  AND current_setting('app.actor_scope',true)='TENANT'
  AND current_setting('app.orca_action',true)='payout_review.create'
  AND NEW.tenant_id::text=current_setting('app.current_tenant',true)
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  AND public.orca_resource_allowed('payout_review',NEW.tenant_id,NULL::uuid,'create')
  AND EXISTS(SELECT 1 FROM public.payout_disputes d JOIN public.payout_lines l ON l.id=d.payout_line_id AND l.tenant_id=d.tenant_id
    WHERE l.statement_id=NEW.id AND l.tenant_id=NEW.tenant_id AND d.status='OPEN') THEN
  RETURN NEW;
 END IF;
 IF OLD.cutoff_at IS NULL THEN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END IF;
 IF TG_OP='DELETE' OR OLD.status IN ('PAID','CLOSED') THEN RAISE EXCEPTION 'Reviewed payout evidence is immutable' USING ERRCODE='23514'; END IF;
 IF NEW.status IN ('SENT','APPROVED','CLOSED','PAID') AND NOT (OLD.status='DRAFT' AND NEW.status='SENT' AND current_setting('app.system_job',true)='billing_payout' AND public.orca_payout_worker_scope(NEW.tenant_id)) AND NOT (OLD.status='DRAFT' AND NEW.status='CLOSED' AND current_setting('app.system_job',true)='billing_payout_review' AND public.orca_payout_worker_scope(NEW.tenant_id)) AND
  (current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM' OR NOT public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT'])) THEN
  RAISE EXCEPTION 'Payout send, approval and remittance require Accountant' USING ERRCODE='42501'; END IF;
 IF (NEW.status='APPROVED' OR (NEW.status='CLOSED' AND OLD.status<>'DRAFT')) AND NEW.approved_by_platform_user_id::text IS DISTINCT FROM current_setting('app.platform_user',true) THEN
  RAISE EXCEPTION 'Payout approval actor must match current Accountant' USING ERRCODE='42501'; END IF;
 IF NEW.status='CONFIRMED' AND current_setting('app.actor_scope',true) IS DISTINCT FROM 'TENANT' THEN
  RAISE EXCEPTION 'Only Owner confirms reviewed lines' USING ERRCODE='42501'; END IF;
 IF NEW.status='AUTO_CONFIRMED' AND (current_setting('app.system_job',true) IS DISTINCT FROM 'billing_payout_review' OR NOT public.orca_payout_worker_scope(NEW.tenant_id)) THEN
  RAISE EXCEPTION 'Scoped deadline worker required' USING ERRCODE='42501'; END IF;
 IF (to_jsonb(NEW)-ARRAY['status','version','confirmed_by_user_id','confirmed_at','approved_by_platform_user_id','approved_at','approved_amount_vnd','sent_at','closed_at','updated_at'])
  IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','confirmed_by_user_id','confirmed_at','approved_by_platform_user_id','approved_at','approved_amount_vnd','sent_at','closed_at','updated_at'])
  OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Payout snapshot or version changed' USING ERRCODE='23514'; END IF;
 IF NOT ((OLD.status='DRAFT' AND NEW.status='SENT' AND NEW.sent_at IS NOT NULL AND NEW.sent_at<OLD.review_deadline_at)
  OR (OLD.status='SENT' AND NEW.status='CONFIRMED' AND NEW.confirmed_at<OLD.review_deadline_at)
  OR (OLD.status='SENT' AND NEW.status='AUTO_CONFIRMED' AND NEW.confirmed_at>=OLD.review_deadline_at)
  OR (OLD.status='DRAFT' AND NEW.status='CLOSED' AND NEW.closed_at>=OLD.review_deadline_at AND NEW.approved_at IS NULL AND NEW.approved_amount_vnd IS NULL)
  OR (OLD.status IN ('CONFIRMED','AUTO_CONFIRMED') AND NEW.status IN ('APPROVED','CLOSED') AND NEW.approved_by_platform_user_id IS NOT NULL AND NEW.approved_at IS NOT NULL
   AND NEW.approved_at>=OLD.review_deadline_at AND NEW.approved_at<OLD.cutoff_at+interval '7 days'
   AND ((NEW.status='APPROVED' AND NEW.approved_amount_vnd>0) OR (NEW.status='CLOSED' AND NEW.approved_amount_vnd=0 AND NEW.closed_at IS NOT NULL)))
  OR (OLD.status='APPROVED' AND NEW.status='PAID' AND NEW.closed_at IS NOT NULL)) THEN
  RAISE EXCEPTION 'Invalid payout transition' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

COMMIT;
