BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE inbound_discrepancies ADD COLUMN inbound_line_id uuid,
 ADD COLUMN source_ref text, ADD COLUMN payload_hash varchar(64), ADD COLUMN receipt_version integer,
 ADD COLUMN reported_by_platform_user_id uuid REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 ADD COLUMN photo_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE inbound_discrepancies ADD CONSTRAINT inbound_discrepancy_asn_line_fkey
 FOREIGN KEY(tenant_id,inbound_line_id,warehouse_id) REFERENCES inbound_lines(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE UNIQUE INDEX inbound_discrepancy_source_key ON inbound_discrepancies(receipt_id,source_ref);
ALTER TABLE inbound_discrepancies DROP CONSTRAINT discrepancy_state_check;
ALTER TABLE inbound_discrepancies ADD CONSTRAINT discrepancy_state_check CHECK (
 qty>0 AND discrepancy_type IN ('SHORT','OVER','DAMAGED','SHORT_SHELF_LIFE','OTHER')
 AND (discrepancy_type<>'OTHER' OR source_ref IS NOT NULL)
 AND status IN ('OPEN','APPROVED','REJECTED') AND (status<>'APPROVED' OR approved_by_platform_user_id IS NOT NULL));
ALTER TABLE inbound_discrepancies ADD CONSTRAINT discrepancy_report_provenance CHECK (
 source_ref IS NULL OR (inbound_line_id IS NOT NULL AND payload_hash IS NOT NULL AND payload_hash ~ '^[0-9a-f]{64}$'
 AND receipt_version IS NOT NULL AND receipt_version>1 AND reported_by_platform_user_id IS NOT NULL
 AND length(trim(reason)) BETWEEN 1 AND 1000 AND cardinality(photo_ids)<=10));

CREATE FUNCTION orca_asn_discrepancy_allowed(warehouse uuid,operation text) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM' AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.current_tenant',true),'') IS NULL AND current_setting('app.orca_action',true)='asn_discrepancy.'||operation
 AND operation IN ('read','create') AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
 AND public.orca_warehouse_allowed(warehouse)
 AND public.orca_has_platform_role(CASE WHEN operation='create' THEN ARRAY['WAREHOUSE_STAFF'] ELSE ARRAY['WAREHOUSE_STAFF','WAREHOUSE_MANAGER'] END);
$$;
CREATE FUNCTION orca_asn_discrepancy_context(warehouse uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.orca_asn_discrepancy_allowed(warehouse,'read') OR public.orca_asn_discrepancy_allowed(warehouse,'create');
$$;
CREATE FUNCTION orca_asn_discrepancy_lot_allowed(seller uuid,lot uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT coalesce(public.orca_asn_discrepancy_context(nullif(current_setting('app.warehouse',true),'')::uuid),false) THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.receiving_records WHERE tenant_id=seller AND lot_id=lot AND count_id IS NOT NULL AND public.orca_asn_discrepancy_context(warehouse_id));
END $$;
DO $$ DECLARE p record; t text; predicate text; BEGIN
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts','inbound_lines','receipt_counts','receiving_records','receipt_inspections','receipt_evidence','inbound_discrepancies','product_lots'] LOOP
  predicate='public.orca_asn_discrepancy_context(warehouse_id)';
  IF t='product_lots' THEN predicate='public.orca_asn_discrepancy_lot_allowed(tenant_id,id)'; END IF;
  IF t='inbound_shipments' THEN predicate=predicate||' AND status NOT IN (''DRAFT'',''SUBMITTED'',''CANCELLED'')'; END IF;
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression FROM pg_policy WHERE polrelid=t::regclass AND polcmd='r' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR (%s))',p.polname,t,p.expression,predicate);
  END LOOP;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts'] LOOP
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid=t::regclass AND polcmd='w' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR public.orca_asn_discrepancy_allowed(warehouse_id,''create'')) WITH CHECK ((%s) OR public.orca_asn_discrepancy_allowed(warehouse_id,''create''))',p.polname,t,p.expression,p.checked);
  END LOOP;
 END LOOP;
 FOR p IN SELECT polname,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid='inbound_discrepancies'::regclass AND polcmd='a' LOOP
  EXECUTE format('ALTER POLICY %I ON inbound_discrepancies WITH CHECK ((%s) OR public.orca_asn_discrepancy_allowed(warehouse_id,''create''))',p.polname,p.checked);
 END LOOP;
END $$;

CREATE FUNCTION orca_discrepancy_report_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
 SELECT * INTO counter FROM public.receipt_counts WHERE receipt_id=header.id AND inbound_line_id=line.id;
 IF NOT coalesce(public.orca_asn_discrepancy_allowed(NEW.warehouse_id,'create'),false) OR header.id IS NULL OR line.id IS NULL OR counter.id IS NULL
 OR header.status<>'RECEIVING' OR asn.status NOT IN ('RECEIVING','DISCREPANCY')
 OR NEW.reported_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
 OR NEW.receipt_version IS DISTINCT FROM header.version+1 OR NEW.status<>'OPEN' OR NEW.version<>1
 OR NEW.approved_by_platform_user_id IS NOT NULL OR NEW.seller_acknowledged_at IS NOT NULL OR NEW.created_at<header.started_at
 OR EXISTS(SELECT 1 FROM public.inbound_lines l WHERE l.inbound_shipment_id=asn.id AND NOT EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=header.id AND c.inbound_line_id=l.id))
 OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.receipt_id=header.id AND (r.qc_state<>'REVIEW_REQUIRED' OR NOT EXISTS(SELECT 1 FROM public.receipt_inspections i WHERE i.receiving_record_id=r.id AND i.status='PROPOSED')))
 OR EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=header.id AND c.counted_at>NEW.created_at)
 OR EXISTS(SELECT 1 FROM public.receipt_inspections i JOIN public.receiving_records r ON r.id=i.receiving_record_id WHERE r.receipt_id=header.id AND i.inspected_at>NEW.created_at) THEN
  RAISE EXCEPTION 'Reporting requires complete current count/QC, revision and assigned Staff actor' USING ERRCODE='23514';
 END IF;
 IF NEW.discrepancy_type IN ('SHORT','OVER') THEN
  expected_qty=CASE NEW.discrepancy_type WHEN 'SHORT' THEN line.declared_qty-counter.received_qty ELSE counter.received_qty-line.declared_qty END;
  expected_source='count:'||counter.id||':'||NEW.discrepancy_type;
  IF NEW.receiving_record_id IS NOT NULL THEN RAISE EXCEPTION 'Quantity discrepancy refers to the whole ASN line' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO rec FROM public.receiving_records WHERE id=NEW.receiving_record_id AND receipt_id=header.id AND inbound_line_id=line.id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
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
CREATE TRIGGER orca_discrepancy_report_guard BEFORE INSERT OR UPDATE OR DELETE ON inbound_discrepancies FOR EACH ROW EXECUTE FUNCTION orca_discrepancy_report_guard();
CREATE FUNCTION orca_discrepancy_parent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.orca_action',true) IS DISTINCT FROM 'asn_discrepancy.create' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='inbound_receipts' THEN
  IF (to_jsonb(NEW)-'version'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'version'-'updated_at') OR NEW.version<>OLD.version+1
  OR NOT EXISTS(SELECT 1 FROM public.inbound_discrepancies d WHERE d.receipt_id=NEW.id AND d.receipt_version=NEW.version AND d.source_ref IS NOT NULL AND d.xmin=pg_current_xact_id()::text::xid) THEN
   RAISE EXCEPTION 'Reporting may only advance receipt revision with a new discrepancy' USING ERRCODE='23514'; END IF;
 ELSE
  IF (to_jsonb(NEW)-'status'-'version'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'version'-'updated_at') OR OLD.status NOT IN ('RECEIVING','DISCREPANCY') OR NEW.status<>'DISCREPANCY' OR NEW.version<>OLD.version+1
  OR NOT EXISTS(SELECT 1 FROM public.inbound_receipts h JOIN public.inbound_discrepancies d ON d.receipt_id=h.id WHERE h.inbound_shipment_id=NEW.id AND d.receipt_version=h.version AND d.xmin=pg_current_xact_id()::text::xid) THEN
   RAISE EXCEPTION 'Reporting may only flag an actual discrepancy on its ASN' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_discrepancy_receipt_guard BEFORE UPDATE ON inbound_receipts FOR EACH ROW EXECUTE FUNCTION orca_discrepancy_parent_guard();
CREATE TRIGGER orca_discrepancy_asn_guard BEFORE UPDATE ON inbound_shipments FOR EACH ROW EXECUTE FUNCTION orca_discrepancy_parent_guard();
CREATE FUNCTION orca_discrepancy_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.source_ref IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.inbound_receipts h JOIN public.inbound_shipments a ON a.id=h.inbound_shipment_id WHERE h.id=NEW.receipt_id AND h.version>=NEW.receipt_version AND a.status='DISCREPANCY') THEN
  RAISE EXCEPTION 'Discrepancy reporting must advance receipt revision and flag its ASN atomically' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER orca_discrepancy_commit_guard AFTER INSERT ON inbound_discrepancies DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_discrepancy_commit_guard();
COMMIT;
