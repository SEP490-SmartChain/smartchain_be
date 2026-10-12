BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE receipt_reviews (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, receipt_id uuid NOT NULL,
 operation_key uuid NOT NULL, payload_hash varchar(64) NOT NULL CHECK(payload_hash ~ '^[0-9a-f]{64}$'),
 decision text NOT NULL CHECK(decision IN ('APPROVE','RETURN')),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 1000),
 inspection_ids uuid[] NOT NULL CHECK(cardinality(inspection_ids)<=5000),
 discrepancy_ids uuid[] NOT NULL CHECK(cardinality(discrepancy_ids)<=5100),
 receipt_version integer NOT NULL CHECK(receipt_version>1),
 reviewed_by_platform_user_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 reviewed_at timestamptz(6) NOT NULL,
 notification_event_id uuid NOT NULL,
 CONSTRAINT receipt_reviews_receipt_fkey FOREIGN KEY(tenant_id,receipt_id,warehouse_id) REFERENCES inbound_receipts(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT receipt_reviews_notification_event_id_fkey FOREIGN KEY(notification_event_id) REFERENCES outbox_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX receipt_reviews_tenant_id_operation_key_key ON receipt_reviews(tenant_id,operation_key);
CREATE UNIQUE INDEX receipt_reviews_receipt_id_receipt_version_key ON receipt_reviews(receipt_id,receipt_version);
CREATE UNIQUE INDEX receipt_reviews_notification_event_id_key ON receipt_reviews(notification_event_id);
CREATE INDEX receipt_reviews_warehouse_id_reviewed_at_idx ON receipt_reviews(warehouse_id,reviewed_at);
ALTER TABLE inbound_receipts DROP CONSTRAINT receipt_state_check;
ALTER TABLE inbound_receipts ADD CONSTRAINT receipt_state_check CHECK(status IN ('RECEIVING','APPROVED','COMPLETED','CANCELLED') AND (completed_at IS NULL OR completed_at>=started_at) AND (status<>'COMPLETED' OR completed_at IS NOT NULL));

CREATE FUNCTION orca_asn_review_allowed(warehouse uuid,operation text) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM' AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND current_setting('app.orca_action',true)='asn_review.'||operation AND operation IN ('read','create')
 AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid AND public.orca_warehouse_allowed(warehouse)
 AND public.orca_has_platform_role(CASE WHEN operation='create' THEN ARRAY['WAREHOUSE_MANAGER'] ELSE ARRAY['WAREHOUSE_STAFF','WAREHOUSE_MANAGER'] END);
$$;
CREATE FUNCTION orca_asn_review_context(warehouse uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.orca_asn_review_allowed(warehouse,'read') OR public.orca_asn_review_allowed(warehouse,'create');
$$;
CREATE FUNCTION orca_asn_review_lot_allowed(seller uuid,lot uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT coalesce(public.orca_asn_review_context(nullif(current_setting('app.warehouse',true),'')::uuid),false) THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.receiving_records WHERE tenant_id=seller AND lot_id=lot AND count_id IS NOT NULL AND public.orca_asn_review_context(warehouse_id));
END $$;
CREATE FUNCTION orca_asn_review_product_allowed(seller uuid,product uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT coalesce(public.orca_asn_review_context(nullif(current_setting('app.warehouse',true),'')::uuid),false) THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.product_lots WHERE tenant_id=seller AND product_id=product AND public.orca_asn_review_lot_allowed(tenant_id,id));
END $$;
ALTER TABLE receipt_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipt_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read ON receipt_reviews FOR SELECT USING(orca_asn_review_context(warehouse_id) OR orca_asn_qc_context(warehouse_id));
CREATE POLICY orca_read_guard ON receipt_reviews AS RESTRICTIVE FOR SELECT USING(orca_asn_review_context(warehouse_id) OR orca_asn_qc_context(warehouse_id));
CREATE POLICY orca_create ON receipt_reviews FOR INSERT WITH CHECK(orca_asn_review_allowed(warehouse_id,'create'));
CREATE POLICY orca_create_guard ON receipt_reviews AS RESTRICTIVE FOR INSERT WITH CHECK(orca_asn_review_allowed(warehouse_id,'create'));
CREATE POLICY orca_update_guard ON receipt_reviews AS RESTRICTIVE FOR UPDATE USING(false) WITH CHECK(false);
CREATE POLICY orca_delete_guard ON receipt_reviews AS RESTRICTIVE FOR DELETE USING(false);
DO $$ DECLARE p record; t text; predicate text; BEGIN
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts','inbound_lines','receipt_counts','receiving_records','receipt_inspections','qc_results','receipt_evidence','inbound_discrepancies','product_lots','products','warehouses'] LOOP
  predicate='public.orca_asn_review_context(warehouse_id)';
  IF t='warehouses' THEN predicate='public.orca_asn_review_context(id)';
  ELSIF t='product_lots' THEN predicate='public.orca_asn_review_lot_allowed(tenant_id,id)';
  ELSIF t='products' THEN predicate='public.orca_asn_review_product_allowed(tenant_id,id)'; END IF;
  IF t='inbound_shipments' THEN predicate=predicate||' AND status NOT IN (''DRAFT'',''SUBMITTED'',''CANCELLED'')'; END IF;
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression FROM pg_policy WHERE polrelid=t::regclass AND polcmd='r' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR (%s))',p.polname,t,p.expression,predicate);
  END LOOP;
  IF t='products' THEN EXECUTE format('CREATE POLICY orca_review_read ON products FOR SELECT USING(%s)',predicate); END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts','receiving_records','product_lots','products'] LOOP
  predicate='public.orca_asn_review_allowed(warehouse_id,''create'')';
  IF t='product_lots' THEN predicate='public.orca_asn_review_allowed(nullif(current_setting(''app.warehouse'',true),'''')::uuid,''create'') AND public.orca_asn_review_lot_allowed(tenant_id,id)';
  ELSIF t='products' THEN predicate='public.orca_asn_review_allowed(nullif(current_setting(''app.warehouse'',true),'''')::uuid,''create'') AND public.orca_asn_review_product_allowed(tenant_id,id)'; END IF;
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid=t::regclass AND polcmd='w' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR (%s)) WITH CHECK ((%s) OR (%s))',p.polname,t,p.expression,predicate,p.checked,predicate);
  END LOOP;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT SELECT,INSERT ON receipt_reviews TO app_user; END IF;
END $$;

CREATE FUNCTION orca_receipt_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header public.inbound_receipts; shipment public.inbound_shipments; qc_ids uuid[]; report_ids uuid[];
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Manager decisions are immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO header FROM public.inbound_receipts WHERE id=NEW.receipt_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 SELECT * INTO shipment FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
 SELECT coalesce(array_agg(i.id ORDER BY i.id),'{}') INTO qc_ids FROM public.receiving_records r
 JOIN LATERAL (SELECT * FROM public.receipt_inspections q WHERE q.receiving_record_id=r.id ORDER BY inspection_version DESC LIMIT 1) i ON true WHERE r.receipt_id=header.id;
 SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO report_ids FROM public.inbound_discrepancies WHERE receipt_id=header.id AND source_ref IS NOT NULL;
 IF NOT coalesce(public.orca_asn_review_allowed(NEW.warehouse_id,'create'),false) OR header.id IS NULL OR header.status<>'RECEIVING'
 OR shipment.status NOT IN ('RECEIVING','DISCREPANCY') OR NEW.receipt_version<>header.version+1
 OR NEW.reviewed_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid OR NEW.reviewed_at<header.started_at
 OR NEW.inspection_ids IS DISTINCT FROM qc_ids OR NEW.discrepancy_ids IS DISTINCT FROM report_ids
 OR NOT EXISTS(SELECT 1 FROM public.receipt_counts WHERE receipt_id=header.id)
 OR EXISTS(SELECT 1 FROM public.inbound_lines l WHERE l.inbound_shipment_id=shipment.id AND NOT EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=header.id AND c.inbound_line_id=l.id))
 OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.receipt_id=header.id AND (r.qc_state<>'REVIEW_REQUIRED' OR NOT EXISTS(SELECT 1 FROM public.receipt_inspections q WHERE q.id=ANY(qc_ids) AND q.receiving_record_id=r.id AND q.status='PROPOSED')))
 OR EXISTS(SELECT 1 FROM public.receipt_inspections q WHERE q.id=ANY(qc_ids) AND q.inspected_at>NEW.reviewed_at)
 OR EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=header.id AND c.counted_at>NEW.reviewed_at) THEN
  RAISE EXCEPTION 'Review requires complete current evidence, revision and assigned Manager' USING ERRCODE='23514'; END IF;
 IF NEW.decision='APPROVE' AND (
  EXISTS(SELECT 1 FROM public.receipt_counts c JOIN public.inbound_lines l ON l.id=c.inbound_line_id WHERE c.receipt_id=header.id AND c.received_qty<>l.declared_qty
   AND NOT EXISTS(SELECT 1 FROM public.inbound_discrepancies d WHERE d.receipt_id=header.id AND d.source_ref='count:'||c.id||':'||CASE WHEN c.received_qty<l.declared_qty THEN 'SHORT' ELSE 'OVER' END))
  OR EXISTS(SELECT 1 FROM public.receipt_inspections q WHERE q.id=ANY(qc_ids) AND q.quarantined_qty+q.rejected_qty>0
   AND NOT EXISTS(SELECT 1 FROM public.inbound_discrepancies d WHERE d.receipt_id=header.id AND d.source_ref='inspection:'||q.id||':'||q.reason_code))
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
CREATE TRIGGER orca_receipt_review_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_reviews FOR EACH ROW EXECUTE FUNCTION orca_receipt_review_guard();

CREATE FUNCTION orca_receipt_review_effect_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
   OR (to_jsonb(NEW)-ARRAY['version','status','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','status','updated_at']) THEN RAISE EXCEPTION 'Review must advance its receipt only' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT v.* INTO decision FROM public.receipt_reviews v JOIN public.inbound_receipts h ON h.id=v.receipt_id WHERE h.inbound_shipment_id=NEW.id AND v.receipt_version=h.version AND v.xmin=pg_current_xact_id()::text::xid;
  IF decision.id IS NULL OR NEW.version<>OLD.version+1 OR OLD.status NOT IN ('RECEIVING','DISCREPANCY')
   OR NEW.status::text<>(CASE decision.decision WHEN 'APPROVE' THEN 'READY_FOR_PUTAWAY' ELSE 'RECEIVING' END)
   OR (to_jsonb(NEW)-ARRAY['version','status','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','status','updated_at']) THEN RAISE EXCEPTION 'Review may only release or return receiving work' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_receipt_review_record BEFORE UPDATE ON receiving_records FOR EACH ROW EXECUTE FUNCTION orca_receipt_review_effect_guard();
CREATE TRIGGER orca_receipt_review_header BEFORE UPDATE ON inbound_receipts FOR EACH ROW EXECUTE FUNCTION orca_receipt_review_effect_guard();
CREATE TRIGGER orca_receipt_review_asn BEFORE UPDATE ON inbound_shipments FOR EACH ROW EXECUTE FUNCTION orca_receipt_review_effect_guard();
CREATE FUNCTION orca_receipt_review_metadata_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.orca_action',true)='asn_review.create' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
  RAISE EXCEPTION 'Review may lock but never change product or lot metadata' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_receipt_review_product_lock BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION orca_receipt_review_metadata_guard();
CREATE TRIGGER orca_receipt_review_lot_lock BEFORE UPDATE ON product_lots FOR EACH ROW EXECUTE FUNCTION orca_receipt_review_metadata_guard();

CREATE FUNCTION orca_receipt_review_outbox_allowed(event_type text,aggregate_type text,aggregate uuid,seller uuid,warehouse uuid,owner_scope text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT coalesce(public.orca_asn_review_allowed(warehouse,'create'),false) THEN RETURN false; END IF;
 RETURN event_type='receipt.reviewed' AND aggregate_type='receipt_review' AND owner_scope='TENANT' AND EXISTS(SELECT 1 FROM public.receipt_reviews v WHERE v.id=aggregate AND v.tenant_id=seller AND v.warehouse_id=warehouse AND v.reviewed_by_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid AND v.xmin=pg_current_xact_id()::text::xid);
END $$;
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid='outbox_events'::regclass AND polcmd='a' LOOP
  EXECUTE format('ALTER POLICY %I ON outbox_events WITH CHECK ((%s) OR public.orca_receipt_review_outbox_allowed(type,aggregate_type,aggregate_id,tenant_id,warehouse_id,owner_scope::text))',p.polname,p.checked);
 END LOOP;
END $$;
-- The commit validator reads only its linked event; API callers receive no outbox SELECT grant.
CREATE FUNCTION orca_receipt_review_commit_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE header public.inbound_receipts; shipment public.inbound_shipments; event public.outbox_events;
BEGIN
 SELECT * INTO header FROM public.inbound_receipts WHERE id=NEW.receipt_id;
 SELECT * INTO shipment FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
 SELECT * INTO event FROM public.outbox_events WHERE id=NEW.notification_event_id;
 IF header.version<>NEW.receipt_version OR header.status<>(CASE NEW.decision WHEN 'APPROVE' THEN 'APPROVED' ELSE 'RECEIVING' END)
 OR shipment.status::text<>(CASE NEW.decision WHEN 'APPROVE' THEN 'READY_FOR_PUTAWAY' ELSE 'RECEIVING' END)
 OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.receipt_id=header.id AND r.qc_state::text<>(CASE NEW.decision WHEN 'APPROVE' THEN 'APPROVED' ELSE 'PENDING' END))
 OR event.id IS NULL OR event.tenant_id<>NEW.tenant_id OR event.warehouse_id<>NEW.warehouse_id OR event.type<>'receipt.reviewed' OR event.aggregate_type<>'receipt_review' OR event.aggregate_id<>NEW.id
 OR event.owner_scope<>'TENANT' OR event.status<>'PENDING' OR event.schema_version<>1
 OR event.payload IS DISTINCT FROM jsonb_build_object('version',1,'reviewId',NEW.id,'receiptId',NEW.receipt_id,'decision',NEW.decision,'receiptVersion',NEW.receipt_version) THEN
  RAISE EXCEPTION 'Decision, dispositions, parent revisions and seller notification intent must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION orca_receipt_review_commit_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER orca_receipt_review_commit_guard AFTER INSERT ON receipt_reviews DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_receipt_review_commit_guard();
COMMIT;
