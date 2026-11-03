-- SS-1288 / UC-140–143: Accountant review of a processed settlement batch.
-- * Manual match (UC-140/141): an unmatched or ambiguous row is linked to exactly one shipment of the
--   batch carrier; the API recomputes the classification with the same pure domain function as the
--   worker, this function re-checks carrier/scope and records the override evidence.
-- * Completion now also verifies MANUALLY_MATCHED rows; posting stays one COD_CREDIT per parcel.
-- * Export (UC-142) reads bounded pages for a streamed workbook.
-- * Carrier disputes (UC-143) are platform records (a carrier file spans many sellers): one dispute per
--   discrepancy row, append-only correspondence, explicit state machine. Resolution records the outcome
--   only; any money adjustment is a separate evidenced correction, never posted here.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- UC-141: candidate expectation for a manual match (same carrier, outbound, exactly one shipment).
CREATE FUNCTION orca_recon_manual_candidate(p_batch_id uuid, p_row_number integer, p_tracking_number text)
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
   coalesce(min(s.cod_amount_vnd),0)::text, coalesce(min(s.purchase_expected_fee_vnd),0)::text,
   coalesce(min(s.chargeable_weight_g),0), count(s.id)::integer
  FROM public.shipments s
  WHERE s.tracking_number=p_tracking_number AND s.carrier_id=b.carrier_id AND s.direction='OUTBOUND';
END $$;

-- UC-141: apply the recomputed classification. Only NOT_FOUND/AMBIGUOUS rows are matchable, the shipment
-- must belong to the batch carrier and appear once in the batch, and the override is evidence.
CREATE FUNCTION orca_recon_apply_manual_match(p_batch_id uuid, p_row_number integer, p_shipment_id uuid,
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
 SELECT * INTO s FROM public.shipments WHERE id=p_shipment_id AND carrier_id=b.carrier_id AND direction='OUTBOUND';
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

-- UC-141 + UC-125: same as the SP6 completion, now also posting manually matched rows (BR-39 unchanged).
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
 UPDATE public.reconciliation_records SET verified_at=now(),updated_at=now()
  WHERE batch_id=b.id AND match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED') AND verified_at IS NULL;
 FOR rec IN SELECT r.id,r.tenant_id,r.shipment_id,r.actual_collected_cod_amount AS cod,r.remittance_basis,r.withheld_purchase_fee_vnd
   FROM public.reconciliation_records r
   WHERE r.batch_id=b.id AND r.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED') AND r.shipment_id IS NOT NULL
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

-- UC-142: bounded export pages; the API streams them into one workbook without holding the batch in memory.
CREATE FUNCTION orca_recon_export_records(p_batch_id uuid, p_exceptions_only boolean, p_after_row integer, p_limit integer)
RETURNS TABLE(row_number integer, tracking_number text, match_status text, discrepancies text[], expected_fee_vnd text,
 actual_fee_vnd text, fee_difference_vnd text, expected_cod_vnd text, collected_cod_vnd text, remitted_cod_vnd text,
 cod_difference_vnd text, withheld_freight_vnd text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.read'
  OR p_limit NOT BETWEEN 1 AND 5000 THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.reconciliation_batches b WHERE b.id=p_batch_id AND b.ownership_scope='PLATFORM') THEN
  RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE='P0002';
 END IF;
 RETURN QUERY
  SELECT r.row_number,r.tracking_number,r.match_status::text,r.discrepancy_types,r.expected_fee::bigint::text,
   r.actual_fee::bigint::text,r.fee_difference::bigint::text,r.expected_cod_amount::bigint::text,
   r.actual_collected_cod_amount::bigint::text,r.actual_remitted_cod_amount::bigint::text,
   r.cod_difference::bigint::text,r.withheld_purchase_fee_vnd::bigint::text
  FROM public.reconciliation_records r
  WHERE r.batch_id=p_batch_id AND r.row_number>coalesce(p_after_row,0)
   AND (NOT p_exceptions_only OR r.match_status NOT IN ('AUTO_MATCHED','MANUALLY_MATCHED') OR cardinality(r.discrepancy_types)>0)
  ORDER BY r.row_number LIMIT p_limit;
END $$;

-- The SP6 review page hid manual matches inside "exceptions"; a manual match with no discrepancy is resolved.
CREATE OR REPLACE FUNCTION orca_recon_batch_records(p_batch_id uuid, p_exceptions_only boolean, p_after_row integer, p_limit integer)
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
   AND (NOT p_exceptions_only OR r.match_status NOT IN ('AUTO_MATCHED','MANUALLY_MATCHED') OR cardinality(r.discrepancy_types)>0)
  ORDER BY r.row_number LIMIT p_limit;
END $$;

CREATE TABLE carrier_disputes (
  id UUID PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  carrier_id UUID NOT NULL REFERENCES carriers(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id UUID NOT NULL REFERENCES reconciliation_batches(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status TEXT NOT NULL DEFAULT 'OPEN',
  claimed_amount_vnd NUMERIC(20,0) NOT NULL,
  resolved_amount_vnd NUMERIC(20,0),
  external_ticket_ref TEXT,
  created_by_platform_user_id UUID NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TIMESTAMPTZ(6),
  version INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT carrier_disputes_status_check CHECK (status IN ('OPEN','SUBMITTED','ACKNOWLEDGED','RESOLVED','REJECTED')),
  CONSTRAINT carrier_disputes_amount_check CHECK (claimed_amount_vnd >= 0 AND (resolved_amount_vnd IS NULL OR resolved_amount_vnd >= 0)),
  CONSTRAINT carrier_disputes_resolution_check CHECK ((status IN ('RESOLVED','REJECTED')) = (resolved_at IS NOT NULL)
    AND (status <> 'RESOLVED' OR resolved_amount_vnd IS NOT NULL)),
  CONSTRAINT carrier_disputes_external_ref_check CHECK (external_ticket_ref IS NULL OR length(external_ticket_ref) BETWEEN 1 AND 100)
);
CREATE INDEX carrier_disputes_status_created_idx ON carrier_disputes(status, created_at DESC, id DESC);
CREATE INDEX carrier_disputes_batch_idx ON carrier_disputes(batch_id);

-- A discrepancy row belongs to at most one dispute, so the same difference is never claimed twice.
CREATE TABLE carrier_dispute_records (
  dispute_id UUID NOT NULL REFERENCES carrier_disputes(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  record_id UUID NOT NULL REFERENCES reconciliation_records(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  claimed_amount_vnd NUMERIC(20,0) NOT NULL CHECK (claimed_amount_vnd >= 0),
  PRIMARY KEY (dispute_id, record_id),
  CONSTRAINT carrier_dispute_records_record_key UNIQUE (record_id)
);

CREATE TABLE carrier_dispute_events (
  id UUID PRIMARY KEY,
  dispute_id UUID NOT NULL REFERENCES carrier_disputes(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('OPENED','STATUS_CHANGED','NOTE')),
  from_status TEXT,
  to_status TEXT,
  note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 2000),
  actor_platform_user_id UUID NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX carrier_dispute_events_dispute_idx ON carrier_dispute_events(dispute_id, created_at, id);

ALTER TABLE carrier_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE carrier_disputes FORCE ROW LEVEL SECURITY;
ALTER TABLE carrier_dispute_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE carrier_dispute_records FORCE ROW LEVEL SECURITY;
ALTER TABLE carrier_dispute_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE carrier_dispute_events FORCE ROW LEVEL SECURITY;
CREATE TRIGGER orca_append_only BEFORE UPDATE OR DELETE ON carrier_dispute_records
  FOR EACH ROW EXECUTE FUNCTION orca_append_only();
CREATE TRIGGER orca_append_only BEFORE UPDATE OR DELETE ON carrier_dispute_events
  FOR EACH ROW EXECUTE FUNCTION orca_append_only();

-- UC-143: open a dispute from discrepancy rows of one batch (freight/COD differences or unknown waybills).
CREATE FUNCTION orca_recon_open_dispute(p_batch_id uuid, p_row_numbers integer[], p_external_ref text, p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.reconciliation_batches%ROWTYPE; dispute uuid:=gen_random_uuid(); claimed numeric:=0; n integer;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid; code text;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.update'
  OR p_row_numbers IS NULL OR cardinality(p_row_numbers) NOT BETWEEN 1 AND 500
  OR (p_external_ref IS NOT NULL AND length(p_external_ref) NOT BETWEEN 1 AND 100)
  OR (p_note IS NOT NULL AND length(p_note) NOT BETWEEN 1 AND 2000) THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO b FROM public.reconciliation_batches WHERE id=p_batch_id AND ownership_scope='PLATFORM' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 SELECT count(*) INTO n FROM public.reconciliation_records r
  WHERE r.batch_id=b.id AND r.row_number=ANY(p_row_numbers) AND r.match_status<>'INVALID'
   AND (r.match_status IN ('NOT_FOUND','AMBIGUOUS') OR cardinality(r.discrepancy_types)>0);
 IF n<>(SELECT count(DISTINCT x) FROM unnest(p_row_numbers) x) THEN
  RAISE EXCEPTION 'RECORD_NOT_DISPUTABLE' USING ERRCODE='23514';
 END IF;
 code:='CD-'||to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYYMMDD')||'-'||upper(substr(replace(dispute::text,'-',''),1,8));
 INSERT INTO public.carrier_disputes(id,code,carrier_id,batch_id,status,claimed_amount_vnd,external_ticket_ref,created_by_platform_user_id)
  VALUES(dispute,code,b.carrier_id,b.id,'OPEN',0,p_external_ref,actor);
 BEGIN
  INSERT INTO public.carrier_dispute_records(dispute_id,record_id,claimed_amount_vnd)
   SELECT dispute,r.id,abs(r.fee_difference)+abs(coalesce(r.cod_difference,0))
   FROM public.reconciliation_records r WHERE r.batch_id=b.id AND r.row_number=ANY(p_row_numbers);
 EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'RECORD_ALREADY_DISPUTED' USING ERRCODE='23505';
 END;
 SELECT coalesce(sum(claimed_amount_vnd),0) INTO claimed FROM public.carrier_dispute_records WHERE dispute_id=dispute;
 UPDATE public.carrier_disputes SET claimed_amount_vnd=claimed WHERE id=dispute;
 INSERT INTO public.carrier_dispute_events(id,dispute_id,kind,to_status,note,actor_platform_user_id)
  VALUES(gen_random_uuid(),dispute,'OPENED','OPEN',p_note,actor);
 RETURN jsonb_build_object('id',dispute,'code',code,'claimedAmountVnd',trunc(claimed)::bigint::text,'records',n);
END $$;

-- UC-143: status changes follow OPEN → SUBMITTED → ACKNOWLEDGED → RESOLVED|REJECTED with optimistic version.
CREATE FUNCTION orca_recon_update_dispute(p_dispute_id uuid, p_expected_version integer, p_status text,
 p_external_ref text, p_resolved_amount_vnd numeric, p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE d public.carrier_disputes%ROWTYPE; actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
 allowed boolean;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.update'
  OR (p_note IS NOT NULL AND length(p_note) NOT BETWEEN 1 AND 2000)
  OR (p_external_ref IS NOT NULL AND length(p_external_ref) NOT BETWEEN 1 AND 100) THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO d FROM public.carrier_disputes WHERE id=p_dispute_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'DISPUTE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 IF d.version<>p_expected_version THEN RAISE EXCEPTION 'DISPUTE_STALE' USING ERRCODE='40001'; END IF;
 IF p_status IS NULL THEN
  IF p_note IS NULL THEN RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501'; END IF;
  INSERT INTO public.carrier_dispute_events(id,dispute_id,kind,note,actor_platform_user_id)
   VALUES(gen_random_uuid(),d.id,'NOTE',p_note,actor);
  UPDATE public.carrier_disputes SET version=version+1,updated_at=now(),
    external_ticket_ref=coalesce(p_external_ref,external_ticket_ref) WHERE id=d.id;
  RETURN jsonb_build_object('id',d.id,'status',d.status,'version',d.version+1);
 END IF;
 allowed:=CASE d.status
  WHEN 'OPEN' THEN p_status IN ('SUBMITTED','RESOLVED','REJECTED')
  WHEN 'SUBMITTED' THEN p_status IN ('ACKNOWLEDGED','RESOLVED','REJECTED')
  WHEN 'ACKNOWLEDGED' THEN p_status IN ('RESOLVED','REJECTED')
  ELSE false END;
 IF NOT allowed THEN RAISE EXCEPTION 'DISPUTE_INVALID_TRANSITION' USING ERRCODE='23514'; END IF;
 IF p_status='RESOLVED' AND (p_resolved_amount_vnd IS NULL OR p_resolved_amount_vnd<0 OR p_resolved_amount_vnd<>trunc(p_resolved_amount_vnd)) THEN
  RAISE EXCEPTION 'DISPUTE_RESOLUTION_REQUIRED' USING ERRCODE='23514';
 END IF;
 IF p_status='SUBMITTED' AND coalesce(p_external_ref,d.external_ticket_ref) IS NULL AND p_note IS NULL THEN
  -- BR: not every carrier has a ticket API; a manual submission needs either its reference or a note.
  RAISE EXCEPTION 'DISPUTE_SUBMISSION_EVIDENCE_REQUIRED' USING ERRCODE='23514';
 END IF;
 UPDATE public.carrier_disputes SET status=p_status,version=version+1,updated_at=now(),
   external_ticket_ref=coalesce(p_external_ref,external_ticket_ref),
   resolved_amount_vnd=CASE WHEN p_status='RESOLVED' THEN p_resolved_amount_vnd ELSE resolved_amount_vnd END,
   resolved_at=CASE WHEN p_status IN ('RESOLVED','REJECTED') THEN now() ELSE NULL END
  WHERE id=d.id;
 INSERT INTO public.carrier_dispute_events(id,dispute_id,kind,from_status,to_status,note,actor_platform_user_id)
  VALUES(gen_random_uuid(),d.id,'STATUS_CHANGED',d.status,p_status,p_note,actor);
 RETURN jsonb_build_object('id',d.id,'status',p_status,'version',d.version+1);
END $$;

CREATE FUNCTION orca_recon_disputes(p_status text, p_batch_id uuid, p_limit integer, p_before timestamptz)
RETURNS TABLE(id uuid, code text, carrier_code text, batch_id uuid, status text, claimed_amount_vnd text,
 resolved_amount_vnd text, external_ticket_ref text, records integer, version integer, created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.read'
  OR p_limit NOT BETWEEN 1 AND 101 THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 RETURN QUERY
  SELECT d.id,d.code,c.code,d.batch_id,d.status,d.claimed_amount_vnd::bigint::text,d.resolved_amount_vnd::bigint::text,
   d.external_ticket_ref,(SELECT count(*)::integer FROM public.carrier_dispute_records x WHERE x.dispute_id=d.id),
   d.version,d.created_at,d.updated_at
  FROM public.carrier_disputes d JOIN public.carriers c ON c.id=d.carrier_id
  WHERE (p_status IS NULL OR d.status=p_status) AND (p_batch_id IS NULL OR d.batch_id=p_batch_id)
   AND (p_before IS NULL OR d.created_at<p_before)
  ORDER BY d.created_at DESC,d.id DESC LIMIT p_limit;
END $$;

CREATE FUNCTION orca_recon_dispute_detail(p_dispute_id uuid) RETURNS jsonb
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
     'claimedAmountVnd',x.claimed_amount_vnd::bigint::text) ORDER BY r.row_number)
    FROM public.carrier_dispute_records x JOIN public.reconciliation_records r ON r.id=x.record_id WHERE x.dispute_id=d.id),'[]'::jsonb),
   'events',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',e.kind,'fromStatus',e.from_status,'toStatus',e.to_status,
     'note',e.note,'createdAt',to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY e.created_at,e.id)
    FROM public.carrier_dispute_events e WHERE e.dispute_id=d.id),'[]'::jsonb))
  INTO result FROM public.carrier_disputes d WHERE d.id=p_dispute_id;
 IF result IS NULL THEN RAISE EXCEPTION 'DISPUTE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 RETURN result;
END $$;

DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['orca_recon_manual_candidate(uuid,integer,text)',
   'orca_recon_apply_manual_match(uuid,integer,uuid,jsonb,text)','orca_recon_export_records(uuid,boolean,integer,integer)',
   'orca_recon_open_dispute(uuid,integer[],text,text)','orca_recon_update_dispute(uuid,integer,text,text,numeric,text)',
   'orca_recon_disputes(text,uuid,integer,timestamptz)','orca_recon_dispute_detail(uuid)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,r); END IF;
  END LOOP;
 END LOOP;
END $$;

COMMIT;
