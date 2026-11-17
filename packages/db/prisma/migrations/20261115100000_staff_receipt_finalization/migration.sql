BEGIN;
SET LOCAL lock_timeout='3s';

-- Staff finalization reuses the receipt decision transaction and its existing row scopes.
CREATE OR REPLACE FUNCTION orca_asn_review_allowed(warehouse uuid,operation text) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM' AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND current_setting('app.orca_action',true)='asn_review.'||operation AND operation IN ('read','create')
 AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid AND public.orca_warehouse_allowed(warehouse)
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF','WAREHOUSE_MANAGER']);
$$;

-- Carton billing retains its separate assignment and role requirement.
CREATE POLICY staff_finalize_cannot_confirm_cartons ON receipt_carton_confirmations
 AS RESTRICTIVE FOR INSERT WITH CHECK(public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']));

CREATE OR REPLACE FUNCTION orca_receipt_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header public.inbound_receipts; shipment public.inbound_shipments; qc_ids uuid[]; report_ids uuid[];
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Receipt decisions are immutable' USING ERRCODE='23514'; END IF;
 IF NEW.decision='RETURN' AND NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
  RAISE EXCEPTION 'Returning a receipt requires an assigned Manager' USING ERRCODE='42501';
 END IF;
 SELECT * INTO header FROM public.inbound_receipts WHERE id=NEW.receipt_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 SELECT * INTO shipment FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
 SELECT coalesce(array_agg(i.id ORDER BY i.id),'{}') INTO qc_ids FROM public.receiving_records r
 JOIN LATERAL (SELECT * FROM public.receipt_inspections q WHERE q.receiving_record_id=r.id ORDER BY inspection_version DESC LIMIT 1) i ON true WHERE r.receipt_id=header.id AND EXISTS(SELECT 1 FROM public.receipt_counts active_count WHERE active_count.id=r.count_id AND active_count.receiving_round=header.receiving_round);
 SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO report_ids FROM public.inbound_discrepancies WHERE receipt_id=header.id AND receiving_round=header.receiving_round AND source_ref IS NOT NULL;
 IF NOT coalesce(public.orca_asn_review_allowed(NEW.warehouse_id,'create'),false) OR header.id IS NULL OR header.status<>'RECEIVING'
 OR shipment.status NOT IN ('RECEIVING','DISCREPANCY') OR NEW.receipt_version<>header.version+1
 OR NEW.reviewed_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid OR NEW.reviewed_at<header.started_at
 OR NEW.inspection_ids IS DISTINCT FROM qc_ids OR NEW.discrepancy_ids IS DISTINCT FROM report_ids
 OR NOT EXISTS(SELECT 1 FROM public.receipt_counts WHERE receipt_id=header.id AND receiving_round=header.receiving_round)
 OR EXISTS(SELECT 1 FROM public.inbound_lines l WHERE l.inbound_shipment_id=shipment.id AND NOT EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=header.id AND c.receiving_round=header.receiving_round AND c.inbound_line_id=l.id))
 OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.receipt_id=header.id AND EXISTS(SELECT 1 FROM public.receipt_counts active_count WHERE active_count.id=r.count_id AND active_count.receiving_round=header.receiving_round) AND (r.qc_state<>'REVIEW_REQUIRED' OR NOT EXISTS(SELECT 1 FROM public.receipt_inspections q WHERE q.id=ANY(qc_ids) AND q.receiving_record_id=r.id AND q.status='PROPOSED')))
 OR EXISTS(SELECT 1 FROM public.receipt_inspections q WHERE q.id=ANY(qc_ids) AND q.inspected_at>NEW.reviewed_at)
 OR EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=header.id AND c.receiving_round=header.receiving_round AND c.counted_at>NEW.reviewed_at) THEN
  RAISE EXCEPTION 'Review requires complete current evidence, revision and assigned warehouse actor' USING ERRCODE='23514'; END IF;
 IF NEW.decision='APPROVE' AND (
  EXISTS(SELECT 1 FROM public.receipt_counts c JOIN public.inbound_lines l ON l.id=c.inbound_line_id WHERE c.receipt_id=header.id AND c.receiving_round=header.receiving_round AND c.received_qty<>l.declared_qty
   AND NOT EXISTS(SELECT 1 FROM public.inbound_discrepancies d WHERE d.receipt_id=header.id AND d.receiving_round=header.receiving_round AND d.source_ref='count:'||c.id||':'||CASE WHEN c.received_qty<l.declared_qty THEN 'SHORT' ELSE 'OVER' END))
  OR EXISTS(SELECT 1 FROM public.receipt_inspections q WHERE q.id=ANY(qc_ids) AND q.quarantined_qty+q.rejected_qty>0
   AND NOT EXISTS(SELECT 1 FROM public.inbound_discrepancies d WHERE d.receipt_id=header.id AND d.receiving_round=header.receiving_round AND d.source_ref='inspection:'||q.id||':'||q.reason_code))
 ) THEN RAISE EXCEPTION 'Every physical variance must be reported before approval' USING ERRCODE='23514'; END IF;
 IF NEW.decision='APPROVE' AND (
  EXISTS(SELECT 1 FROM public.receipt_inspections q CROSS JOIN LATERAL unnest(q.photo_ids) photo
   WHERE q.id=ANY(qc_ids) AND NOT EXISTS(SELECT 1 FROM public.receipt_evidence e WHERE e.id=photo AND e.receiving_record_id=q.receiving_record_id AND e.tenant_id=q.tenant_id AND e.warehouse_id=q.warehouse_id AND e.verified_at IS NOT NULL))
  OR EXISTS(SELECT 1 FROM public.receipt_inspections q JOIN public.receiving_records r ON r.id=q.receiving_record_id
   JOIN public.product_lots l ON l.id=r.lot_id JOIN public.products p ON p.id=l.product_id JOIN public.warehouses w ON w.id=r.warehouse_id
   WHERE q.id=ANY(qc_ids) AND q.accepted_qty>0 AND
    (l.status NOT IN ('SELLABLE','NEAR_EXPIRY') OR (l.expires_on IS NOT NULL AND l.expires_on<=(r.received_at AT TIME ZONE w.time_zone)::date)
     OR (p.track_expiry AND (l.expires_on IS NULL OR coalesce(p.shelf_life_days,l.expires_on-l.manufactured_on) IS NULL
      OR coalesce(p.shelf_life_days,l.expires_on-l.manufactured_on)<=0
      OR (l.expires_on-(r.received_at AT TIME ZONE w.time_zone)::date)*100<coalesce(p.shelf_life_days,l.expires_on-l.manufactured_on)*p.min_inbound_shelf_life_pct))))
 ) THEN RAISE EXCEPTION 'Approval requires current verified photos and eligible physical goods' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_review_media_required() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.decision='APPROVE' AND NOT EXISTS(SELECT 1 FROM public.receipt_evidence e WHERE e.receiving_round=NEW.receiving_round AND e.verified_at IS NOT NULL AND e.deleted_at IS NULL
   AND (public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) OR e.content_type IN ('video/mp4','video/webm'))
   AND e.tenant_id=NEW.tenant_id AND e.warehouse_id=NEW.warehouse_id AND (e.receipt_id=NEW.receipt_id OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.id=e.receiving_record_id AND r.receipt_id=NEW.receipt_id))) THEN
  RAISE EXCEPTION 'Confirm receiving media before approval' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_review_effect_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE decision public.receipt_reviews; proposal public.receipt_inspections; receipt_status text;
BEGIN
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

CREATE OR REPLACE FUNCTION orca_receipt_review_commit_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE header public.inbound_receipts; shipment public.inbound_shipments; event public.outbox_events;
BEGIN
 SELECT * INTO header FROM public.inbound_receipts WHERE id=NEW.receipt_id;
 SELECT * INTO shipment FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
 SELECT * INTO event FROM public.outbox_events WHERE id=NEW.notification_event_id;
 IF header.receiving_round<>NEW.receiving_round+(CASE WHEN NEW.decision='RETURN' THEN 1 ELSE 0 END) OR header.version<>NEW.receipt_version OR ((NEW.decision='APPROVE' AND header.status NOT IN ('APPROVED','COMPLETED'))
    OR (NEW.decision='RETURN' AND header.status<>'RECEIVING'))
 OR shipment.status::text<>(CASE header.status WHEN 'COMPLETED' THEN 'COMPLETED' WHEN 'APPROVED' THEN 'READY_FOR_PUTAWAY' ELSE 'RECEIVING' END)
 OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.receipt_id=header.id AND EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.id=r.count_id AND c.receiving_round=NEW.receiving_round) AND r.qc_state::text<>(CASE NEW.decision WHEN 'APPROVE' THEN 'APPROVED' ELSE 'PENDING' END))
 OR event.id IS NULL OR event.tenant_id<>NEW.tenant_id OR event.warehouse_id<>NEW.warehouse_id OR event.type<>'receipt.reviewed' OR event.aggregate_type<>'receipt_review' OR event.aggregate_id<>NEW.id
 OR event.owner_scope<>'TENANT' OR event.status<>'PENDING' OR event.schema_version<>1
 OR event.payload IS DISTINCT FROM jsonb_build_object('version',1,'reviewId',NEW.id,'receiptId',NEW.receipt_id,'decision',NEW.decision,'receiptVersion',NEW.receipt_version) THEN
  RAISE EXCEPTION 'Decision, dispositions, parent revisions and seller notification intent must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION orca_asn_notification_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE review public.receipt_reviews; header public.inbound_receipts; shipment public.inbound_shipments;
 actual bigint; accepted bigint; quarantined bigint; rejected bigint; expected jsonb; owner_email text;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Receipt notification evidence cannot be deleted' USING ERRCODE='42501'; END IF;
 IF TG_OP='INSERT' THEN
  SELECT * INTO review FROM public.receipt_reviews WHERE id=NEW.review_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id
   AND xmin=pg_current_xact_id()::text::xid;
  SELECT * INTO header FROM public.inbound_receipts WHERE id=review.receipt_id;
  SELECT * INTO shipment FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
  SELECT coalesce(sum(received_qty),0) INTO actual FROM public.receipt_counts WHERE receipt_id=header.id AND receiving_round=review.receiving_round;
  SELECT coalesce(sum(accepted_qty),0),coalesce(sum(quarantined_qty),0),coalesce(sum(rejected_qty),0)
   INTO accepted,quarantined,rejected FROM public.receiving_records r WHERE receipt_id=header.id AND EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.id=r.count_id AND c.receiving_round=review.receiving_round);
  expected=jsonb_build_object('asnId',shipment.id,'asnCode',shipment.asn_code,'receiptId',header.id,'reviewId',review.id,
   'receiptVersion',review.receipt_version,'receivedQty',actual,'acceptedQty',accepted,'quarantinedQty',quarantined,'rejectedQty',rejected);
  IF NOT coalesce(public.orca_asn_review_allowed(NEW.warehouse_id,'create'),false)
   OR review.id IS NULL OR review.decision<>'APPROVE' OR review.reviewed_by_platform_user_id<>nullif(current_setting('app.platform_user',true),'')::uuid
   OR header.receiving_round<>review.receiving_round OR header.status NOT IN ('APPROVED','COMPLETED') OR header.version<>review.receipt_version
   OR shipment.status::text<>(CASE header.status WHEN 'COMPLETED' THEN 'COMPLETED' ELSE 'READY_FOR_PUTAWAY' END)
   OR actual<>accepted+quarantined+rejected OR NEW.payload IS DISTINCT FROM expected
   OR NEW.status<>'PENDING' OR NEW.claim_ref IS NOT NULL OR NEW.claimed_by_user_id IS NOT NULL OR NEW.recipient IS NOT NULL
   OR NEW.claimed_at IS NOT NULL OR NEW.completed_at IS NOT NULL THEN
   RAISE EXCEPTION 'Receipt notification requires the current approved physical evidence' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['status','claim_ref','claimed_by_user_id','recipient','claimed_at','completed_at','updated_at'])
  IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','claim_ref','claimed_by_user_id','recipient','claimed_at','completed_at','updated_at'])
  OR NOT coalesce(public.orca_asn_notification_owner(NEW.tenant_id),false) THEN
  RAISE EXCEPTION 'Notification identity, seller and payload are immutable' USING ERRCODE='42501'; END IF;
 IF OLD.status='PENDING' AND NEW.status='CLAIMED' THEN
  SELECT email INTO owner_email FROM public.users WHERE tenant_id=NEW.tenant_id AND id=nullif(current_setting('app.seller_user',true),'')::uuid
   AND status='ACTIVE' AND deleted_at IS NULL;
  IF NEW.claimed_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid
   OR NEW.recipient IS DISTINCT FROM owner_email OR NEW.claim_ref IS NULL OR NEW.claimed_at IS NULL
   OR NEW.claimed_at<OLD.created_at OR NEW.completed_at IS NOT NULL THEN
   RAISE EXCEPTION 'Claim recipient must be the authenticated active Owner' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.status='CLAIMED' AND NEW.status IN ('DELIVERED','FAILED','UNKNOWN')
  AND (NEW.claim_ref,NEW.claimed_by_user_id,NEW.recipient,NEW.claimed_at) IS NOT DISTINCT FROM (OLD.claim_ref,OLD.claimed_by_user_id,OLD.recipient,OLD.claimed_at)
  AND NEW.claimed_by_user_id=nullif(current_setting('app.seller_user',true),'')::uuid
  AND NEW.completed_at IS NOT NULL AND NEW.completed_at>=NEW.claimed_at THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'Notification delivery requires its original claim; uncertain delivery cannot be reset' USING ERRCODE='42501';
END $$;

-- Physical putaway accepts the expected product's unambiguous barcode as well as its SKU.
CREATE OR REPLACE FUNCTION orca_putaway_action_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t public.putaway_tasks;l public.product_lots;p public.products;f public.bin_locations;b public.bin_locations;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Putaway scan and assignment evidence is immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO t FROM public.putaway_tasks WHERE id=NEW.task_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 IF t.id IS NULL OR t.operation_key NOT LIKE 'putaway-plan:%' OR t.status NOT IN ('OPEN','ASSIGNED')
 OR t.version<>NEW.expected_version OR t.task_kind<>'INBOUND'
 OR current_setting('app.actor_scope',true)<>'PLATFORM'
 OR NEW.actor_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
 OR NEW.warehouse_id IS DISTINCT FROM nullif(current_setting('app.warehouse',true),'')::uuid
 OR NOT public.orca_warehouse_allowed(NEW.warehouse_id)
 OR NOT public.orca_putaway_staff(NEW.assignee_id,NEW.warehouse_id)
 OR NEW.operation_key NOT LIKE 'putaway-'||lower(NEW.kind)||':'||t.id::text||':'||NEW.actor_id::text||':%'
 OR NOT public.orca_putaway_ready(t.receiving_record_id) THEN
  RAISE EXCEPTION 'Live scoped putaway task/actor/source is required' USING ERRCODE='42501'; END IF;
 IF NEW.kind='ASSIGN' THEN
  IF current_setting('app.orca_action',true)<>'putaway.update'
   OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
   OR (NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AND (t.status<>'OPEN' OR NEW.assignee_id<>NEW.actor_id)) THEN
   RAISE EXCEPTION 'Only Manager assignment or Staff self-claim is permitted' USING ERRCODE='42501'; END IF;
 ELSE
  IF current_setting('app.orca_action',true)<>'inventory.update' OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
   OR t.status<>'ASSIGNED' OR t.assigned_to_platform_user_id IS DISTINCT FROM NEW.actor_id OR NEW.assignee_id<>NEW.actor_id
   OR NEW.qty<>t.qty THEN RAISE EXCEPTION 'Assigned Staff and exact task quantity are required' USING ERRCODE='42501'; END IF;
  SELECT * INTO l FROM public.product_lots WHERE id=t.lot_id AND tenant_id=t.tenant_id;
  SELECT * INTO p FROM public.products WHERE id=l.product_id AND tenant_id=t.tenant_id;
  SELECT * INTO f FROM public.bin_locations WHERE id=t.from_bin_id AND warehouse_id=t.warehouse_id;
  SELECT * INTO b FROM public.bin_locations WHERE id=t.to_bin_id AND warehouse_id=t.warehouse_id;
  IF p.id IS NULL OR f.id IS NULL OR b.id IS NULL OR NEW.from_bin_scan NOT IN (f.code,coalesce(f.barcode,f.code)) OR NEW.to_bin_scan NOT IN (b.code,coalesce(b.barcode,b.code))
   OR (NEW.sku_scan<>p.sku AND (
     NEW.sku_scan IS DISTINCT FROM p.barcode
     OR EXISTS(SELECT 1 FROM public.products other
      WHERE other.tenant_id=p.tenant_id AND other.id<>p.id
       AND (other.sku=NEW.sku_scan OR other.barcode=NEW.sku_scan))))
   OR NEW.lot_scan<>l.lot_code THEN
   RAISE EXCEPTION 'Physical bin/SKU/lot scans do not match task' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;

COMMIT;
