BEGIN;

CREATE TABLE public.asn_policy_adjustments (
 id uuid PRIMARY KEY, asn_id uuid NOT NULL, receipt_id uuid NOT NULL,
 tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 receipt_version integer NOT NULL CHECK(receipt_version>0), next_round integer,
 status text NOT NULL CHECK(status IN ('REINSPECT','MANUAL_REQUIRED','APPLIED','RELABEL_REQUIRED','RELABEL_VERIFIED')),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 1000),
 old_policy jsonb NOT NULL, new_policy jsonb NOT NULL, lot_details jsonb, relabel_proof jsonb,
 created_at timestamptz(6) NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,asn_id,warehouse_id) REFERENCES public.inbound_shipments(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(tenant_id,receipt_id,warehouse_id) REFERENCES public.inbound_receipts(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(tenant_id,product_id) REFERENCES public.products(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK((status='REINSPECT')=(next_round IS NOT NULL))
);
CREATE INDEX asn_policy_adjustments_asn_id_product_id_next_round_idx ON public.asn_policy_adjustments(asn_id,product_id,next_round);
ALTER TABLE public.asn_policy_adjustments ENABLE ROW LEVEL SECURITY;
CREATE POLICY asn_policy_adjustment_read ON public.asn_policy_adjustments FOR SELECT USING (
 current_setting('app.actor_scope',true)='PLATFORM'
 AND warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
 AND public.orca_warehouse_allowed(warehouse_id)
 AND EXISTS (SELECT 1 FROM public.inbound_shipments a WHERE a.id=asn_id AND a.warehouse_id=asn_policy_adjustments.warehouse_id)
);

CREATE FUNCTION orca_asn_policy_reinspection(asn uuid, receipt uuid, receiving_round integer) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.orca_action',true)='asn_review.create'
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER'])
 AND EXISTS (SELECT 1 FROM public.asn_policy_adjustments a
 WHERE a.asn_id=$1 AND ($2 IS NULL OR a.receipt_id=$2) AND ($3 IS NULL OR a.next_round=$3)
  AND a.status='REINSPECT' AND a.xmin=pg_current_xact_id()::text::xid);
$$;

CREATE OR REPLACE FUNCTION orca_asn_receipt_policy(asn_id uuid, product_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE snapshot jsonb; policy jsonb; sku public.products;
BEGIN
 SELECT a.lot_expiry_policy_snapshot INTO snapshot
 FROM public.inbound_shipments a WHERE a.id=asn_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT a.new_policy INTO policy FROM public.asn_policy_adjustments a
 JOIN public.inbound_receipts h ON h.id=a.receipt_id
 WHERE a.asn_id=orca_asn_receipt_policy.asn_id AND a.product_id=orca_asn_receipt_policy.product_id
  AND ((a.status='REINSPECT' AND a.next_round<=h.receiving_round)
   OR (h.status='COMPLETED' AND a.status IN ('APPLIED','RELABEL_REQUIRED','RELABEL_VERIFIED')))
 ORDER BY a.created_at DESC,a.id DESC LIMIT 1;
 IF FOUND THEN RETURN policy || jsonb_build_object('source','APPROVED_ADJUSTMENT'); END IF;
 IF snapshot IS NOT NULL THEN
  policy := snapshot->'byProductId'->product_id::text;
  IF snapshot->>'schemaVersion' IS DISTINCT FROM '1' OR policy IS NULL THEN
   RAISE EXCEPTION 'SKU policy is missing from the submitted ASN snapshot' USING ERRCODE='23514';
  END IF;
  RETURN policy || jsonb_build_object('source','SUBMITTED_SNAPSHOT');
 END IF;
 SELECT p.* INTO sku FROM public.products p
 JOIN public.inbound_lines l ON l.product_id=p.id AND l.tenant_id=p.tenant_id
 WHERE l.inbound_shipment_id=orca_asn_receipt_policy.asn_id AND p.id=orca_asn_receipt_policy.product_id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN public.orca_sku_receipt_policy(sku) || jsonb_build_object('source','LEGACY_LIVE');
END $$;

CREATE OR REPLACE FUNCTION orca_receiving_round_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header public.inbound_receipts; target_receipt uuid; count_ref uuid; evidence_round integer;
BEGIN
 IF TG_TABLE_NAME='inbound_receipts' THEN
  IF TG_OP='INSERT' THEN
   IF NEW.receiving_round<>1 THEN RAISE EXCEPTION 'A receipt starts at receiving round one' USING ERRCODE='23514'; END IF;
  ELSIF NEW.receiving_round IS DISTINCT FROM OLD.receiving_round THEN
   IF current_setting('app.orca_action',true) IS DISTINCT FROM 'asn_review.create' OR NEW.receiving_round<>OLD.receiving_round+1
    OR NOT (EXISTS(SELECT 1 FROM public.receipt_reviews v WHERE v.receipt_id=NEW.id AND v.decision='RETURN' AND v.receiving_round=OLD.receiving_round AND v.receipt_version=NEW.version AND v.xmin=pg_current_xact_id()::text::xid) OR public.orca_asn_policy_reinspection(NEW.inbound_shipment_id,NEW.id,NEW.receiving_round)) THEN
    RAISE EXCEPTION 'Only a new Manager return starts the next receiving round' USING ERRCODE='23514';
   END IF;
  ELSIF TG_OP='UPDATE' AND current_setting('app.orca_action',true)='asn_review.create'
   AND EXISTS(SELECT 1 FROM public.receipt_reviews v WHERE v.receipt_id=NEW.id AND v.decision='RETURN' AND v.receipt_version=NEW.version AND v.xmin=pg_current_xact_id()::text::xid) THEN
   RAISE EXCEPTION 'A returned receipt must start a new receiving round' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 ELSIF TG_TABLE_NAME='receiving_records' THEN
  count_ref=NEW.count_id;
  IF count_ref IS NULL THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME IN ('receipt_inspections','qc_results') THEN
  SELECT count_id INTO count_ref FROM public.receiving_records WHERE id=NEW.receiving_record_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
  IF TG_TABLE_NAME='qc_results' AND count_ref IS NULL THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='inbound_discrepancies' THEN
  IF NEW.source_ref IS NULL THEN RETURN NEW; END IF;
  target_receipt=NEW.receipt_id;
  evidence_round=NEW.receiving_round;
 ELSE
  target_receipt=NEW.receipt_id;
  IF TG_TABLE_NAME='receipt_evidence' AND target_receipt IS NULL THEN
   SELECT receipt_id INTO target_receipt FROM public.receiving_records WHERE id=NEW.receiving_record_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
   IF NOT EXISTS(SELECT 1 FROM public.receiving_records r JOIN public.receipt_counts c ON c.id=r.count_id WHERE r.id=NEW.receiving_record_id AND c.receiving_round=NEW.receiving_round AND r.tenant_id=NEW.tenant_id AND r.warehouse_id=NEW.warehouse_id) THEN
    RAISE EXCEPTION 'Lot media must belong to its counted receiving round' USING ERRCODE='23514';
   END IF;
  END IF;
  evidence_round=NEW.receiving_round;
 END IF;
 IF count_ref IS NOT NULL THEN
  SELECT receipt_id,receiving_round INTO target_receipt,evidence_round FROM public.receipt_counts WHERE id=count_ref AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 END IF;
 SELECT * INTO header FROM public.inbound_receipts WHERE id=target_receipt AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 IF header.id IS NULL OR evidence_round IS DISTINCT FROM header.receiving_round THEN
  RAISE EXCEPTION 'Prior receiving rounds are read-only; capture new evidence and recount the goods' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_review_effect_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE decision public.receipt_reviews; proposal public.receipt_inspections; receipt_status text;
BEGIN
 IF TG_TABLE_NAME='inbound_receipts' THEN
  IF public.orca_asn_policy_reinspection(NEW.inbound_shipment_id,NEW.id,NEW.receiving_round)
   AND NEW.version=OLD.version+1 AND OLD.status IN ('RECEIVING','APPROVED')
   AND NEW.status='RECEIVING' AND NEW.receiving_round=OLD.receiving_round+1
   AND (to_jsonb(NEW)-ARRAY['status','version','receiving_round','updated_at'])
    IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','receiving_round','updated_at']) THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='inbound_shipments' THEN
  IF public.orca_asn_policy_reinspection(NEW.id,NULL,NULL)
   AND NEW.version=OLD.version+1 AND OLD.status IN ('ARRIVED','RECEIVING','DISCREPANCY','READY_FOR_PUTAWAY')
   AND NEW.status='RECEIVING' AND (to_jsonb(NEW)-ARRAY['status','version','updated_at'])
    IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','updated_at']) THEN RETURN NEW; END IF;
 END IF;
 IF TG_TABLE_NAME='receiving_records' THEN
  IF TG_OP='UPDATE' AND OLD.count_id IS NOT NULL THEN
  IF (NEW.count_id,NEW.receipt_id,NEW.tenant_id,NEW.warehouse_id,NEW.inbound_line_id,NEW.lot_id,NEW.received_qty,NEW.received_by_platform_user_id,NEW.received_at,NEW.operation_key)
   IS DISTINCT FROM (OLD.count_id,OLD.receipt_id,OLD.tenant_id,OLD.warehouse_id,OLD.inbound_line_id,OLD.lot_id,OLD.received_qty,OLD.received_by_platform_user_id,OLD.received_at,OLD.operation_key) THEN
   RAISE EXCEPTION 'Review cannot rewrite physical count provenance' USING ERRCODE='23514'; END IF;
  IF (NEW.accepted_qty,NEW.quarantined_qty,NEW.rejected_qty,NEW.approved_by_platform_user_id,NEW.evidence_key) IS NOT DISTINCT FROM (OLD.accepted_qty,OLD.quarantined_qty,OLD.rejected_qty,OLD.approved_by_platform_user_id,OLD.evidence_key)
   AND current_setting('app.orca_action',true) IS DISTINCT FROM 'asn_review.create'
   AND (NEW.qc_state=OLD.qc_state OR (current_setting('app.orca_action',true)='asn_qc.create' AND OLD.qc_state='PENDING' AND NEW.qc_state='REVIEW_REQUIRED')) THEN RETURN NEW; END IF;
  ELSIF current_setting('app.orca_action',true) IS DISTINCT FROM 'asn_review.create' THEN RETURN NEW; END IF;
 ELSIF current_setting('app.orca_action',true) IS DISTINCT FROM 'asn_review.create' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='receiving_records' THEN
  SELECT v.* INTO decision FROM public.receipt_reviews v WHERE v.receipt_id=NEW.receipt_id AND v.xmin=pg_current_xact_id()::text::xid;
  SELECT q.* INTO proposal FROM public.receipt_inspections q WHERE q.receiving_record_id=NEW.id AND q.id=ANY(decision.inspection_ids);
  IF decision.id IS NULL OR proposal.id IS NULL OR OLD.qc_state<>'REVIEW_REQUIRED'
   OR NOT coalesce(public.orca_asn_review_allowed(NEW.warehouse_id,'create'),false)
   OR (to_jsonb(NEW)-ARRAY['accepted_qty','quarantined_qty','rejected_qty','qc_state','approved_by_platform_user_id','evidence_key','updated_at'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['accepted_qty','quarantined_qty','rejected_qty','qc_state','approved_by_platform_user_id','evidence_key','updated_at']) THEN
   RAISE EXCEPTION 'Disposition requires a new receipt decision' USING ERRCODE='23514'; END IF;
  IF decision.decision='APPROVE' THEN
   IF (NEW.accepted_qty,NEW.quarantined_qty,NEW.rejected_qty,NEW.qc_state,NEW.approved_by_platform_user_id,NEW.evidence_key)
    IS DISTINCT FROM (proposal.accepted_qty,proposal.quarantined_qty,proposal.rejected_qty,'APPROVED'::"ReceivingQCState",decision.reviewed_by_platform_user_id,'receipt-review:'||decision.id||':'||NEW.id) THEN
    RAISE EXCEPTION 'Approved disposition must match reviewed physical QC' USING ERRCODE='23514'; END IF;
  ELSE
   IF (NEW.accepted_qty,NEW.quarantined_qty,NEW.rejected_qty,NEW.approved_by_platform_user_id,NEW.evidence_key) IS DISTINCT FROM (OLD.accepted_qty,OLD.quarantined_qty,OLD.rejected_qty,OLD.approved_by_platform_user_id,OLD.evidence_key) OR NEW.qc_state<>'PENDING' THEN
    RAISE EXCEPTION 'Returned evidence stays unapproved for another inspection' USING ERRCODE='23514'; END IF;
  END IF;
 ELSIF TG_TABLE_NAME='inbound_receipts' THEN
  SELECT * INTO decision FROM public.receipt_reviews WHERE receipt_id=NEW.id AND receipt_version=NEW.version AND xmin=pg_current_xact_id()::text::xid;
  IF decision.id IS NULL OR NEW.version<>OLD.version+1 OR OLD.status<>'RECEIVING'
   OR (CASE WHEN NEW.status='COMPLETED' THEN
        decision.decision<>'APPROVE' OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
        OR NEW.completed_at IS DISTINCT FROM decision.reviewed_at
        OR EXISTS(SELECT 1 FROM public.receiving_records r JOIN public.receipt_counts c ON c.id=r.count_id
          WHERE r.receipt_id=NEW.id AND c.receiving_round=NEW.receiving_round
            AND r.accepted_qty+r.quarantined_qty>0)
      ELSE NEW.status<>(CASE decision.decision WHEN 'APPROVE' THEN 'APPROVED' ELSE 'RECEIVING' END)
        OR NEW.completed_at IS DISTINCT FROM OLD.completed_at END)
   OR (to_jsonb(NEW)-ARRAY['version','status','updated_at','receiving_round','completed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','status','updated_at','receiving_round','completed_at']) THEN RAISE EXCEPTION 'Review must advance its receipt only' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT v.* INTO decision FROM public.receipt_reviews v JOIN public.inbound_receipts h ON h.id=v.receipt_id WHERE h.inbound_shipment_id=NEW.id AND v.receipt_version=h.version AND v.xmin=pg_current_xact_id()::text::xid;
  SELECT status INTO receipt_status FROM public.inbound_receipts WHERE id=decision.receipt_id;
  IF decision.id IS NULL OR NEW.version<>OLD.version+1 OR OLD.status NOT IN ('RECEIVING','DISCREPANCY')
   OR NEW.status::text<>(CASE receipt_status WHEN 'COMPLETED' THEN 'COMPLETED' WHEN 'APPROVED' THEN 'READY_FOR_PUTAWAY' ELSE 'RECEIVING' END)
   OR (to_jsonb(NEW)-ARRAY['version','status','updated_at','receiving_round']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','status','updated_at','receiving_round']) THEN RAISE EXCEPTION 'Review may only release or return receiving work' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_review_metadata_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.orca_action',true)='asn_review.create' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
  IF TG_TABLE_NAME='product_lots' THEN
   IF NEW.version=OLD.version+1
    AND (to_jsonb(NEW)-ARRAY['lot_code','manufactured_on','expires_on','status','version','updated_at'])
      IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['lot_code','manufactured_on','expires_on','status','version','updated_at'])
    AND EXISTS (SELECT 1 FROM public.asn_policy_adjustments a WHERE a.tenant_id=OLD.tenant_id
      AND a.product_id=OLD.product_id AND a.lot_details->>'lotId'=OLD.id::text
      AND a.xmin=pg_current_xact_id()::text::xid AND (
       (a.status IN ('APPLIED','RELABEL_REQUIRED','REINSPECT') AND NEW.version=(a.lot_details->>'lotVersion')::integer
        AND NEW.lot_code=a.lot_details->>'newCode'
        AND NEW.manufactured_on IS NOT DISTINCT FROM (a.lot_details->>'newManufacturedOn')::date
        AND NEW.expires_on IS NOT DISTINCT FROM (a.lot_details->>'newExpiresOn')::date
        AND NEW.status::text=CASE WHEN a.status='RELABEL_REQUIRED' THEN 'QUARANTINE' ELSE a.lot_details->>'newStatus' END)
       OR (a.status='RELABEL_VERIFIED' AND OLD.status='QUARANTINE'
        AND NEW.version=(a.lot_details->>'lotVersion')::integer+1
        AND (NEW.lot_code,NEW.manufactured_on,NEW.expires_on) IS NOT DISTINCT FROM (OLD.lot_code,OLD.manufactured_on,OLD.expires_on)
        AND NEW.status::text=a.relabel_proof->>'status')
      ))
   THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Review may lock but never change product or lot metadata' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION orca_create_asn_policy_adjustment(
 asn uuid, warehouse uuid, product uuid, op_key uuid, expected_version integer,
 explanation text, proposed jsonb, correction jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE notice public.inbound_shipments; header public.inbound_receipts; lot public.product_lots;
 prior public.asn_policy_adjustments; old_policy jsonb; details jsonb;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
 posted boolean; reinspect boolean; unsafe boolean; result text; new_code text;
 manufactured date; expiry date; local_day date; received_day date; duration integer; effective_status "LotStatus";
BEGIN
 IF NOT coalesce(public.orca_asn_review_allowed(warehouse,'create'),false)
    OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
  RAISE EXCEPTION 'Assigned Manager required' USING ERRCODE='42501';
 END IF;
 IF length(trim(explanation)) NOT BETWEEN 3 AND 1000 OR proposed IS NULL OR jsonb_typeof(proposed)<>'object'
 OR NOT (proposed ?& ARRAY['trackLot','trackExpiry','manufactureRequired','shelfLifeDays','minInboundShelfLifePct','minOutboundDays','nearExpiryDays'])
 OR jsonb_typeof(proposed->'trackLot')<>'boolean' OR jsonb_typeof(proposed->'trackExpiry')<>'boolean'
 OR jsonb_typeof(proposed->'manufactureRequired')<>'boolean' OR jsonb_typeof(proposed->'shelfLifeDays') NOT IN ('number','null')
 OR jsonb_typeof(proposed->'minInboundShelfLifePct')<>'number' OR jsonb_typeof(proposed->'minOutboundDays')<>'number'
 OR jsonb_typeof(proposed->'nearExpiryDays')<>'number'
 OR (proposed->>'shelfLifeDays')::numeric NOT BETWEEN 1 AND 36500
 OR (proposed->>'minInboundShelfLifePct')::numeric NOT BETWEEN 0 AND 100
 OR (proposed->>'shelfLifeDays')::numeric IS DISTINCT FROM (proposed->>'shelfLifeDays')::integer::numeric
 OR (proposed->>'nearExpiryDays')::numeric NOT BETWEEN 0 AND 36500
 OR (proposed->>'minOutboundDays')::numeric NOT BETWEEN 0 AND 36500
 OR (proposed->>'nearExpiryDays')::numeric<>(proposed->>'nearExpiryDays')::integer::numeric
 OR (proposed->>'minOutboundDays')::numeric<>(proposed->>'minOutboundDays')::integer::numeric
 OR scale((proposed->>'minInboundShelfLifePct')::numeric)>2
 OR (NOT (proposed->>'trackLot')::boolean AND ((proposed->>'trackExpiry')::boolean OR (proposed->>'manufactureRequired')::boolean)) THEN
  RAISE EXCEPTION 'A valid complete SKU policy and reason are required' USING ERRCODE='22023';
 END IF;
 SELECT * INTO notice FROM public.inbound_shipments a WHERE a.id=asn AND a.warehouse_id=warehouse FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.inbound_lines i WHERE i.inbound_shipment_id=notice.id AND i.product_id=product) THEN
  RAISE EXCEPTION 'ASN or SKU outside assigned warehouse' USING ERRCODE='P0002';
 END IF;
 SELECT * INTO header FROM public.inbound_receipts h WHERE h.inbound_shipment_id=notice.id AND h.warehouse_id=warehouse FOR UPDATE;
 IF NOT FOUND OR header.status='CANCELLED' THEN
  RAISE EXCEPTION 'ASN has no active or processed warehouse receipt' USING ERRCODE='23514';
 END IF;
 SELECT * INTO prior FROM public.asn_policy_adjustments a WHERE a.id=op_key;
 IF FOUND THEN
  IF (prior.asn_id,prior.product_id,prior.actor_id,prior.reason,prior.new_policy,prior.lot_details->'request')
   IS DISTINCT FROM (asn,product,actor,trim(explanation),proposed,correction) THEN
   RAISE EXCEPTION 'Operation key already has different adjustment data' USING ERRCODE='23514';
  END IF;
  RETURN prior.status;
 END IF;
 IF header.version<>expected_version THEN
  RAISE EXCEPTION 'Receipt version changed' USING ERRCODE='23514';
 END IF;

 old_policy:=public.orca_asn_receipt_policy(asn,product);
 IF old_policy IS NULL THEN RAISE EXCEPTION 'Receipt SKU policy unavailable' USING ERRCODE='23514'; END IF;
 SELECT EXISTS (SELECT 1 FROM public.inventory_transactions t JOIN public.receiving_records r ON r.id=t.ref_id
  WHERE t.ref_type='receiving_record' AND t.type='RECEIVE' AND r.receipt_id=header.id AND t.tenant_id=header.tenant_id)
 INTO posted;
 reinspect:=NOT posted AND header.status IN ('RECEIVING','APPROVED');
 IF reinspect AND correction IS NULL THEN
  INSERT INTO public.asn_policy_adjustments
   (id,asn_id,receipt_id,tenant_id,warehouse_id,product_id,actor_id,receipt_version,next_round,status,reason,old_policy,new_policy)
   VALUES(op_key,asn,header.id,header.tenant_id,warehouse,product,actor,header.version,header.receiving_round+1,'REINSPECT',trim(explanation),old_policy,proposed);
  UPDATE public.inbound_receipts SET status='RECEIVING',version=version+1,receiving_round=receiving_round+1,updated_at=now() WHERE id=header.id;
  UPDATE public.inbound_shipments SET status='RECEIVING',version=version+1,updated_at=now() WHERE id=asn;
  RETURN 'REINSPECT';
 END IF;

 result:='MANUAL_REQUIRED';
 IF correction IS NOT NULL THEN
  IF jsonb_typeof(correction)<>'object' OR NOT (correction ?& ARRAY['lotId','lotCode','manufacturedOn','expiresOn','evidenceId'])
   THEN RAISE EXCEPTION 'Complete lot evidence is required' USING ERRCODE='22023'; END IF;
  new_code:=trim(correction->>'lotCode');
  manufactured:=(correction->>'manufacturedOn')::date;
  expiry:=(correction->>'expiresOn')::date;
  IF new_code IS NULL OR length(new_code) NOT BETWEEN 1 AND 120 OR new_code LIKE 'ORCA:%' THEN
   RAISE EXCEPTION 'Valid physical lot code required' USING ERRCODE='22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.receipt_evidence e WHERE e.id=(correction->>'evidenceId')::uuid
    AND (e.receipt_id=header.id OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.id=e.receiving_record_id AND r.receipt_id=header.id))
    AND e.warehouse_id=warehouse AND e.tenant_id=notice.tenant_id AND e.verified_at IS NOT NULL AND e.deleted_at IS NULL) THEN
   RAISE EXCEPTION 'Verified evidence from this receipt required' USING ERRCODE='23514';
  END IF;
  SELECT * INTO lot FROM public.product_lots l WHERE l.id=(correction->>'lotId')::uuid AND l.product_id=product
   AND l.tenant_id=notice.tenant_id AND EXISTS (SELECT 1 FROM public.receiving_records r WHERE r.receipt_id=header.id AND r.lot_id=l.id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Lot does not belong to this receipt SKU' USING ERRCODE='P0002'; END IF;
  -- Match picking/allocation order: positions first, then their lot metadata.
  PERFORM id FROM public.inventory_stocks s WHERE s.lot_id=lot.id ORDER BY id FOR UPDATE;
  SELECT * INTO STRICT lot FROM public.product_lots l WHERE l.id=lot.id FOR UPDATE;
  SELECT EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.lot_id=lot.id AND r.receipt_id IS DISTINCT FROM header.id)
   OR EXISTS(SELECT 1 FROM public.fulfillment_item_lots f WHERE f.lot_id=lot.id)
   OR EXISTS(SELECT 1 FROM public.inventory_stocks s JOIN public.inventory_reservations r ON r.stock_id=s.id WHERE s.lot_id=lot.id)
   OR (posted AND NOT EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.lot_id=lot.id AND s.on_hand_qty>0 AND s.warehouse_id=warehouse))
   OR (reinspect AND EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.lot_id=lot.id AND s.on_hand_qty>0))
   OR EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.lot_id=lot.id AND (s.warehouse_id<>warehouse OR s.reserved_qty>0))
   OR EXISTS(SELECT 1 FROM public.product_lots l WHERE l.tenant_id=lot.tenant_id AND l.product_id=product AND l.lot_code=new_code AND l.id<>lot.id)
   OR EXISTS(SELECT 1 FROM public.asn_policy_adjustments a WHERE a.lot_details->>'lotId'=lot.id::text AND a.status='RELABEL_REQUIRED')
   OR (lot.status NOT IN ('SELLABLE','NEAR_EXPIRY','EXPIRED') AND NOT (reinspect AND lot.status='QUARANTINE'))
  INTO unsafe;
  IF expiry IS NULL AND (proposed->>'trackExpiry')::boolean AND manufactured IS NOT NULL THEN
   expiry:=manufactured+(proposed->>'shelfLifeDays')::integer;
  END IF;
  SELECT (now() AT TIME ZONE w.time_zone)::date INTO local_day FROM public.warehouses w WHERE w.id=warehouse;
  IF (manufactured IS NULL AND (proposed->>'manufactureRequired')::boolean)
   OR (expiry IS NULL AND (proposed->>'trackExpiry')::boolean)
   OR manufactured>local_day OR (manufactured IS NOT NULL AND expiry IS NOT NULL AND expiry<=manufactured) THEN
   RAISE EXCEPTION 'Physical dates are inconsistent with the approved correction' USING ERRCODE='23514';
  END IF;
  SELECT max((r.received_at AT TIME ZONE w.time_zone)::date) INTO received_day
  FROM public.receiving_records r JOIN public.warehouses w ON w.id=r.warehouse_id
  WHERE r.receipt_id=header.id AND r.lot_id=lot.id;
  duration:=coalesce((proposed->>'shelfLifeDays')::integer,expiry-manufactured);
  IF (proposed->>'trackExpiry')::boolean AND (duration IS NULL OR duration<=0 OR received_day IS NULL) THEN
   RAISE EXCEPTION 'Tracked correction requires the source receipt date and shelf life' USING ERRCODE='23514';
  END IF;
  effective_status:=CASE
   WHEN expiry<=local_day THEN 'EXPIRED'::"LotStatus"
   WHEN (proposed->>'trackExpiry')::boolean AND (expiry-received_day)*100<duration*(proposed->>'minInboundShelfLifePct')::numeric
    THEN 'QUARANTINE'::"LotStatus"
   WHEN expiry IS NOT NULL AND expiry-local_day<=coalesce((SELECT near_expiry_days FROM public.products p WHERE p.id=product), 0)
    THEN 'NEAR_EXPIRY'::"LotStatus" ELSE 'SELLABLE'::"LotStatus" END;
  IF NOT unsafe THEN
   result:=CASE WHEN reinspect THEN 'REINSPECT'
    WHEN new_code=lot.lot_code THEN 'APPLIED' ELSE 'RELABEL_REQUIRED' END;
  END IF;
  details:=jsonb_build_object('request',correction,'lotId',lot.id,'oldCode',lot.lot_code,
   'oldManufacturedOn',lot.manufactured_on,'oldExpiresOn',lot.expires_on,'oldStatus',lot.status,
   'newCode',new_code,'newManufacturedOn',manufactured,'newExpiresOn',expiry,
   'newStatus',effective_status,'lotVersion',lot.version+1);
 END IF;

 INSERT INTO public.asn_policy_adjustments
  (id,asn_id,receipt_id,tenant_id,warehouse_id,product_id,actor_id,receipt_version,next_round,status,reason,old_policy,new_policy,lot_details)
  VALUES(op_key,asn,header.id,header.tenant_id,warehouse,product,actor,header.version,
   CASE WHEN result='REINSPECT' THEN header.receiving_round+1 END,
   result,trim(explanation),old_policy,proposed,details);
 IF result IN ('APPLIED','RELABEL_REQUIRED','REINSPECT') THEN
  UPDATE public.product_lots SET lot_code=new_code,manufactured_on=manufactured,expires_on=expiry,
   status=CASE WHEN result='RELABEL_REQUIRED' THEN 'QUARANTINE'::"LotStatus" ELSE effective_status END,
   version=version+1,updated_at=now() WHERE id=lot.id;
 END IF;
 IF result='REINSPECT' THEN
  UPDATE public.inbound_receipts SET status='RECEIVING',version=version+1,receiving_round=receiving_round+1,updated_at=now() WHERE id=header.id;
  UPDATE public.inbound_shipments SET status='RECEIVING',version=version+1,updated_at=now() WHERE id=asn;
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION orca_verify_asn_adjustment_relabel(asn uuid, warehouse uuid, adjustment uuid, scanned_code text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE item public.asn_policy_adjustments; lot public.product_lots;
 local_day date; effective_status "LotStatus";
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF NOT coalesce(public.orca_asn_review_allowed(warehouse,'create'),false)
    OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
  RAISE EXCEPTION 'Assigned Manager required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO item FROM public.asn_policy_adjustments a WHERE a.id=adjustment AND a.asn_id=asn AND a.warehouse_id=warehouse FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Adjustment outside assigned warehouse' USING ERRCODE='P0002'; END IF;
 IF item.lot_details->'request'->>'lotCode' IS DISTINCT FROM trim(scanned_code) THEN
  RAISE EXCEPTION 'Corrected physical lot code required' USING ERRCODE='23514';
 END IF;
 IF item.status='RELABEL_VERIFIED' THEN RETURN; END IF;
 IF item.status<>'RELABEL_REQUIRED' THEN RAISE EXCEPTION 'Adjustment does not await relabeling' USING ERRCODE='23514'; END IF;
 SELECT * INTO lot FROM public.product_lots l WHERE l.id=(item.lot_details->>'lotId')::uuid AND l.tenant_id=item.tenant_id FOR UPDATE;
 IF NOT FOUND OR lot.status<>'QUARANTINE' OR lot.version<>(item.lot_details->>'lotVersion')::integer OR lot.lot_code<>trim(scanned_code)
 THEN RAISE EXCEPTION 'Physical lot state changed; review the current case' USING ERRCODE='23514'; END IF;
 SELECT (now() AT TIME ZONE w.time_zone)::date INTO local_day FROM public.warehouses w WHERE w.id=warehouse;
 effective_status:=CASE
  WHEN lot.expires_on<=local_day THEN 'EXPIRED'::"LotStatus"
  WHEN item.lot_details->>'newStatus'='QUARANTINE' THEN 'QUARANTINE'::"LotStatus"
  WHEN lot.expires_on IS NOT NULL AND lot.expires_on-local_day<=coalesce((SELECT near_expiry_days FROM public.products p WHERE p.id=lot.product_id),0)
   THEN 'NEAR_EXPIRY'::"LotStatus" ELSE 'SELLABLE'::"LotStatus" END;
 UPDATE public.asn_policy_adjustments SET status='RELABEL_VERIFIED',
  relabel_proof=jsonb_build_object('actorId',actor,'verifiedAt',now(),'scannedCode',trim(scanned_code),'status',effective_status) WHERE id=adjustment;
 UPDATE public.product_lots SET status=effective_status,version=version+1,updated_at=now() WHERE id=lot.id;
END $$;

REVOKE ALL ON FUNCTION orca_create_asn_policy_adjustment(uuid,uuid,uuid,uuid,integer,text,jsonb,jsonb),
 orca_verify_asn_adjustment_relabel(uuid,uuid,uuid,text) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
 FOR principal IN SELECT rolname FROM pg_roles WHERE rolname IN('orca_app','app_user') LOOP
  EXECUTE format('GRANT SELECT ON public.asn_policy_adjustments TO %I',principal);
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_create_asn_policy_adjustment(uuid,uuid,uuid,uuid,integer,text,jsonb,jsonb), public.orca_verify_asn_adjustment_relabel(uuid,uuid,uuid,text) TO %I',principal);
 END LOOP;
END $$;

COMMIT;
