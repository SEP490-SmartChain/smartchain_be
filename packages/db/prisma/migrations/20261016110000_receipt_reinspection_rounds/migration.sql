BEGIN;
SET LOCAL lock_timeout='3s';

-- A returned receipt starts a new physical receiving round. Earlier evidence stays immutable.
ALTER TABLE inbound_receipts ADD COLUMN receiving_round integer NOT NULL DEFAULT 1 CHECK(receiving_round>0);
ALTER TABLE receipt_counts ADD COLUMN receiving_round integer NOT NULL DEFAULT 1 CHECK(receiving_round>0);
ALTER TABLE receipt_evidence ADD COLUMN receiving_round integer NOT NULL DEFAULT 1 CHECK(receiving_round>0);
ALTER TABLE inbound_discrepancies ADD COLUMN receiving_round integer NOT NULL DEFAULT 1 CHECK(receiving_round>0);
ALTER TABLE receipt_reviews ADD COLUMN receiving_round integer NOT NULL DEFAULT 1 CHECK(receiving_round>0);
ALTER TABLE receipt_counts DROP CONSTRAINT receipt_counts_receipt_id_inbound_line_id_key;
ALTER TABLE receipt_counts ADD CONSTRAINT receipt_count_round_line_key UNIQUE(receipt_id,inbound_line_id,receiving_round);
CREATE INDEX receipt_evidence_round_idx ON receipt_evidence(receipt_id,receiving_round) WHERE deleted_at IS NULL;

-- Existing open RETURN receipts must also recount; do not invent historical rounds or discard evidence.
UPDATE inbound_receipts h SET receiving_round=2
WHERE h.status='RECEIVING' AND (SELECT decision FROM receipt_reviews v WHERE v.receipt_id=h.id ORDER BY receipt_version DESC LIMIT 1)='RETURN';

-- The Staff receipt summary may read the Manager's decision and reason under its existing ASN read scope.
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression FROM pg_policy WHERE polrelid='receipt_reviews'::regclass AND polcmd='r' LOOP
  EXECUTE format('ALTER POLICY %I ON receipt_reviews USING ((%s) OR (current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true)=''asn.read'' AND public.orca_resource_allowed(''asn'',tenant_id,warehouse_id,''read'')))',p.polname,p.expression);
 END LOOP;
END $$;

-- These existing operational contexts need count provenance to reject obsolete rounds.
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression FROM pg_policy WHERE polrelid='receipt_counts'::regclass AND polcmd='r' LOOP
  EXECUTE format('ALTER POLICY %I ON receipt_counts USING ((%s) OR public.orca_asn_evidence_context(warehouse_id) OR public.orca_asn_qc_context(warehouse_id) OR (current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true)=''inventory.update'' AND warehouse_id=nullif(current_setting(''app.warehouse'',true),'''')::uuid AND public.orca_has_platform_role(ARRAY[''WAREHOUSE_STAFF'']) AND public.orca_warehouse_allowed(warehouse_id)))',p.polname,p.expression);
 END LOOP;
END $$;

CREATE FUNCTION orca_receiving_round_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header public.inbound_receipts; target_receipt uuid; count_ref uuid; evidence_round integer;
BEGIN
 IF TG_TABLE_NAME='inbound_receipts' THEN
  IF TG_OP='INSERT' THEN
   IF NEW.receiving_round<>1 THEN RAISE EXCEPTION 'A receipt starts at receiving round one' USING ERRCODE='23514'; END IF;
  ELSIF NEW.receiving_round IS DISTINCT FROM OLD.receiving_round THEN
   IF current_setting('app.orca_action',true) IS DISTINCT FROM 'asn_review.create' OR NEW.receiving_round<>OLD.receiving_round+1
    OR NOT EXISTS(SELECT 1 FROM public.receipt_reviews v WHERE v.receipt_id=NEW.id AND v.decision='RETURN' AND v.receiving_round=OLD.receiving_round AND v.receipt_version=NEW.version AND v.xmin=pg_current_xact_id()::text::xid) THEN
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
CREATE TRIGGER orca_receiving_round_header BEFORE INSERT OR UPDATE ON inbound_receipts FOR EACH ROW EXECUTE FUNCTION orca_receiving_round_guard();
CREATE TRIGGER orca_receiving_round_count BEFORE INSERT ON receipt_counts FOR EACH ROW EXECUTE FUNCTION orca_receiving_round_guard();
CREATE TRIGGER orca_receiving_round_evidence BEFORE INSERT OR UPDATE ON receipt_evidence FOR EACH ROW EXECUTE FUNCTION orca_receiving_round_guard();
CREATE TRIGGER orca_receiving_round_report BEFORE INSERT ON inbound_discrepancies FOR EACH ROW EXECUTE FUNCTION orca_receiving_round_guard();
CREATE TRIGGER orca_receiving_round_review BEFORE INSERT ON receipt_reviews FOR EACH ROW EXECUTE FUNCTION orca_receiving_round_guard();
CREATE TRIGGER orca_receiving_round_record BEFORE INSERT OR UPDATE ON receiving_records FOR EACH ROW EXECUTE FUNCTION orca_receiving_round_guard();
CREATE TRIGGER orca_receiving_round_inspection BEFORE INSERT ON receipt_inspections FOR EACH ROW EXECUTE FUNCTION orca_receiving_round_guard();
CREATE TRIGGER orca_receiving_round_finding BEFORE INSERT ON qc_results FOR EACH ROW EXECUTE FUNCTION orca_receiving_round_guard();
CREATE OR REPLACE FUNCTION orca_receipt_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header public.inbound_receipts; shipment public.inbound_shipments; qc_ids uuid[]; report_ids uuid[];
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Manager decisions are immutable' USING ERRCODE='23514'; END IF;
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
  RAISE EXCEPTION 'Review requires complete current evidence, revision and assigned Manager' USING ERRCODE='23514'; END IF;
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

CREATE OR REPLACE FUNCTION orca_receipt_review_effect_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE decision public.receipt_reviews; proposal public.receipt_inspections;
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
   RAISE EXCEPTION 'Disposition requires a new Manager decision' USING ERRCODE='23514'; END IF;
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
   OR NEW.status<>(CASE decision.decision WHEN 'APPROVE' THEN 'APPROVED' ELSE 'RECEIVING' END)
   OR (to_jsonb(NEW)-ARRAY['version','status','updated_at','receiving_round']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','status','updated_at','receiving_round']) THEN RAISE EXCEPTION 'Review must advance its receipt only' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT v.* INTO decision FROM public.receipt_reviews v JOIN public.inbound_receipts h ON h.id=v.receipt_id WHERE h.inbound_shipment_id=NEW.id AND v.receipt_version=h.version AND v.xmin=pg_current_xact_id()::text::xid;
  IF decision.id IS NULL OR NEW.version<>OLD.version+1 OR OLD.status NOT IN ('RECEIVING','DISCREPANCY')
   OR NEW.status::text<>(CASE decision.decision WHEN 'APPROVE' THEN 'READY_FOR_PUTAWAY' ELSE 'RECEIVING' END)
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
 IF header.receiving_round<>NEW.receiving_round+(CASE WHEN NEW.decision='RETURN' THEN 1 ELSE 0 END) OR header.version<>NEW.receipt_version OR header.status<>(CASE NEW.decision WHEN 'APPROVE' THEN 'APPROVED' ELSE 'RECEIVING' END)
 OR shipment.status::text<>(CASE NEW.decision WHEN 'APPROVE' THEN 'READY_FOR_PUTAWAY' ELSE 'RECEIVING' END)
 OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.receipt_id=header.id AND EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.id=r.count_id AND c.receiving_round=NEW.receiving_round) AND r.qc_state::text<>(CASE NEW.decision WHEN 'APPROVE' THEN 'APPROVED' ELSE 'PENDING' END))
 OR event.id IS NULL OR event.tenant_id<>NEW.tenant_id OR event.warehouse_id<>NEW.warehouse_id OR event.type<>'receipt.reviewed' OR event.aggregate_type<>'receipt_review' OR event.aggregate_id<>NEW.id
 OR event.owner_scope<>'TENANT' OR event.status<>'PENDING' OR event.schema_version<>1
 OR event.payload IS DISTINCT FROM jsonb_build_object('version',1,'reviewId',NEW.id,'receiptId',NEW.receipt_id,'decision',NEW.decision,'receiptVersion',NEW.receipt_version) THEN
  RAISE EXCEPTION 'Decision, dispositions, parent revisions and seller notification intent must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION orca_discrepancy_report_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header public.inbound_receipts; asn public.inbound_shipments; line public.inbound_lines;
 counter public.receipt_counts; rec public.receiving_records; qc public.receipt_inspections;
 expected_qty integer; expected_source text; expected_photos uuid[]='{}';
BEGIN
 IF TG_OP<>'INSERT' AND OLD.source_ref IS NOT NULL THEN RAISE EXCEPTION 'Submitted discrepancy evidence is immutable; review uses a separate contract' USING ERRCODE='23514'; END IF;
 IF NEW.source_ref IS NULL AND current_setting('app.orca_action',true) IS DISTINCT FROM 'asn_discrepancy.create' THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
 END IF;
 SELECT * INTO header FROM public.inbound_receipts WHERE id=NEW.receipt_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 SELECT * INTO asn FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
 SELECT * INTO line FROM public.inbound_lines WHERE id=NEW.inbound_line_id AND inbound_shipment_id=asn.id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 SELECT * INTO counter FROM public.receipt_counts WHERE receipt_id=header.id AND receiving_round=header.receiving_round AND inbound_line_id=line.id;
 IF NOT coalesce(public.orca_asn_discrepancy_allowed(NEW.warehouse_id,'create'),false) OR header.id IS NULL OR line.id IS NULL OR counter.id IS NULL
 OR header.status<>'RECEIVING' OR asn.status NOT IN ('RECEIVING','DISCREPANCY')
 OR NEW.reported_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
 OR NEW.receipt_version IS DISTINCT FROM header.version+1 OR NEW.status<>'OPEN' OR NEW.version<>1
 OR NEW.approved_by_platform_user_id IS NOT NULL OR NEW.seller_acknowledged_at IS NOT NULL OR NEW.created_at<header.started_at
 OR EXISTS(SELECT 1 FROM public.inbound_lines l WHERE l.inbound_shipment_id=asn.id AND NOT EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=header.id AND c.receiving_round=header.receiving_round AND c.inbound_line_id=l.id))
 OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.receipt_id=header.id AND EXISTS(SELECT 1 FROM public.receipt_counts active_count WHERE active_count.id=r.count_id AND active_count.receiving_round=header.receiving_round) AND (r.qc_state<>'REVIEW_REQUIRED' OR NOT EXISTS(SELECT 1 FROM public.receipt_inspections i WHERE i.receiving_record_id=r.id AND i.status='PROPOSED')))
 OR EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=header.id AND c.receiving_round=header.receiving_round AND c.counted_at>NEW.created_at)
 OR EXISTS(SELECT 1 FROM public.receipt_inspections i JOIN public.receiving_records r ON r.id=i.receiving_record_id WHERE r.receipt_id=header.id AND EXISTS(SELECT 1 FROM public.receipt_counts active_count WHERE active_count.id=r.count_id AND active_count.receiving_round=header.receiving_round) AND i.inspected_at>NEW.created_at) THEN
  RAISE EXCEPTION 'Reporting requires complete current count/QC, revision and assigned Staff actor' USING ERRCODE='23514';
 END IF;
 IF NEW.discrepancy_type IN ('SHORT','OVER') THEN
  expected_qty=CASE NEW.discrepancy_type WHEN 'SHORT' THEN line.declared_qty-counter.received_qty ELSE counter.received_qty-line.declared_qty END;
  expected_source='count:'||counter.id||':'||NEW.discrepancy_type;
  IF NEW.receiving_record_id IS NOT NULL THEN RAISE EXCEPTION 'Quantity discrepancy refers to the whole ASN line' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO rec FROM public.receiving_records WHERE id=NEW.receiving_record_id AND count_id=counter.id AND receipt_id=header.id AND inbound_line_id=line.id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
  SELECT * INTO qc FROM public.receipt_inspections WHERE receiving_record_id=rec.id ORDER BY inspection_version DESC LIMIT 1;
  IF qc.id IS NULL OR qc.status<>'PROPOSED' OR qc.reason_code<>NEW.discrepancy_type THEN RAISE EXCEPTION 'Quality discrepancy requires the current physical QC evidence' USING ERRCODE='23514'; END IF;
  expected_qty=qc.quarantined_qty+qc.rejected_qty; expected_source='inspection:'||qc.id||':'||qc.reason_code; expected_photos=qc.photo_ids;
  IF EXISTS(SELECT 1 FROM unnest(expected_photos) p WHERE NOT EXISTS(SELECT 1 FROM public.receipt_evidence e WHERE e.id=p AND e.receiving_record_id=rec.id AND e.verified_at IS NOT NULL)) THEN RAISE EXCEPTION 'Quality evidence must still be verified' USING ERRCODE='23514'; END IF;
 END IF;
 IF expected_qty<=0 OR NEW.qty IS DISTINCT FROM expected_qty OR NEW.source_ref IS DISTINCT FROM expected_source OR NEW.photo_ids IS DISTINCT FROM expected_photos THEN
  RAISE EXCEPTION 'Discrepancy quantity and photos must match immutable physical evidence' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rec public.receiving_records; receipt public.inbound_receipts; asn public.inbound_shipments;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid; expected_key text; target_receipt uuid;
BEGIN
 IF NEW.receiving_record_id IS NOT NULL THEN
  SELECT * INTO rec FROM public.receiving_records WHERE id=NEW.receiving_record_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
  IF rec.count_id IS NULL OR rec.qc_state='APPROVED' THEN RAISE EXCEPTION 'Evidence requires an open counted lot' USING ERRCODE='23514'; END IF;
  target_receipt=rec.receipt_id;
 ELSE target_receipt=NEW.receipt_id;
 END IF;
 -- Preserve the global ASN -> receipt lock order for both targets.
 SELECT * INTO receipt FROM public.inbound_receipts WHERE id=target_receipt AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 SELECT * INTO asn FROM public.inbound_shipments WHERE id=receipt.inbound_shipment_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 PERFORM id FROM public.inbound_receipts WHERE id=target_receipt FOR UPDATE;
 expected_key='tenants/'||NEW.tenant_id::text||'/warehouses/'||NEW.warehouse_id::text||'/receipts/'||receipt.id::text||
  CASE WHEN NEW.receiving_record_id IS NULL THEN '' ELSE '/records/'||NEW.receiving_record_id::text END||'/evidence/'||NEW.id::text||
  CASE NEW.content_type WHEN 'image/png' THEN '.png' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/webp' THEN '.webp' WHEN 'video/mp4' THEN '.mp4' WHEN 'video/webm' THEN '.webm' END;
 IF receipt.status IS DISTINCT FROM 'RECEIVING' OR asn.status NOT IN ('ARRIVED','RECEIVING','DISCREPANCY')
  OR NEW.uploaded_by_platform_user_id IS DISTINCT FROM actor OR NEW.object_key IS DISTINCT FROM expected_key THEN
  RAISE EXCEPTION 'Evidence requires an open receipt and its assigned uploader' USING ERRCODE='23514';
 END IF;
 IF TG_OP='INSERT' THEN
  IF NOT coalesce(public.orca_asn_evidence_allowed(NEW.warehouse_id,'create'),false) OR NEW.verified_at IS NOT NULL OR NEW.deleted_at IS NOT NULL
   OR (SELECT count(*) FROM public.receipt_evidence WHERE receiving_round=NEW.receiving_round AND deleted_at IS NULL AND ((NEW.receiving_record_id IS NOT NULL AND receiving_record_id=NEW.receiving_record_id) OR (NEW.receipt_id IS NOT NULL AND receipt_id=NEW.receipt_id)))>=10 THEN
   RAISE EXCEPTION 'An upload intent must be active, unverified and within its target limit' USING ERRCODE='23514';
  END IF;
 ELSE
  IF NOT coalesce(public.orca_asn_evidence_allowed(NEW.warehouse_id,'update'),false) OR OLD.deleted_at IS NOT NULL OR NOT (
   (OLD.verified_at IS NULL AND NEW.verified_at IS NOT NULL AND NEW.deleted_at IS NULL
    AND (to_jsonb(NEW)-'verified_at'-'deleted_at') IS NOT DISTINCT FROM (to_jsonb(OLD)-'verified_at'-'deleted_at'))
   OR (NEW.receiving_record_id IS NULL AND NEW.receipt_id IS NOT NULL AND NEW.deleted_at IS NOT NULL
    AND NEW.verified_at IS NOT DISTINCT FROM OLD.verified_at
    AND (to_jsonb(NEW)-'deleted_at') IS NOT DISTINCT FROM (to_jsonb(OLD)-'deleted_at'))
  ) THEN
   RAISE EXCEPTION 'Evidence metadata is immutable; only the uploader can confirm or remove receipt-session media' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_review_media_required() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.decision='APPROVE' AND NOT EXISTS(SELECT 1 FROM public.receipt_evidence e WHERE e.receiving_round=NEW.receiving_round AND e.verified_at IS NOT NULL AND e.deleted_at IS NULL AND e.tenant_id=NEW.tenant_id AND e.warehouse_id=NEW.warehouse_id AND (e.receipt_id=NEW.receipt_id OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.id=e.receiving_record_id AND r.receipt_id=NEW.receipt_id))) THEN
  RAISE EXCEPTION 'Confirm receiving media before approval' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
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
   OR header.receiving_round<>review.receiving_round OR header.status<>'APPROVED' OR header.version<>review.receipt_version OR shipment.status<>'READY_FOR_PUTAWAY'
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
COMMIT;
