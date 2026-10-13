BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE receipt_inspections (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, receiving_record_id uuid NOT NULL,
 operation_key uuid NOT NULL, payload_hash varchar(64) NOT NULL CHECK(payload_hash ~ '^[0-9a-f]{64}$'),
 inspection_version integer NOT NULL CHECK(inspection_version>0), receipt_version integer NOT NULL CHECK(receipt_version>1),
 accepted_qty integer NOT NULL CHECK(accepted_qty BETWEEN 0 AND 1000000),
 quarantined_qty integer NOT NULL CHECK(quarantined_qty BETWEEN 0 AND 1000000),
 rejected_qty integer NOT NULL CHECK(rejected_qty BETWEEN 0 AND 1000000),
 reason_code text NOT NULL CHECK(reason_code IN ('NONE','DAMAGED','SHORT_SHELF_LIFE','OTHER')),
 reason text NOT NULL CHECK(length(reason)<=1000), photo_ids uuid[] NOT NULL,
 inspected_by_platform_user_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 inspected_at timestamptz(6) NOT NULL, status "QCResultStatus" NOT NULL DEFAULT 'PROPOSED',
 CONSTRAINT receipt_inspections_record_fkey FOREIGN KEY(tenant_id,receiving_record_id,warehouse_id) REFERENCES receiving_records(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK(cardinality(photo_ids)<=10),
 CHECK((quarantined_qty+rejected_qty=0 AND reason_code='NONE') OR (quarantined_qty+rejected_qty>0 AND reason_code<>'NONE' AND length(trim(reason))>0)),
 CHECK(reason_code<>'DAMAGED' OR cardinality(photo_ids)>0)
);
CREATE UNIQUE INDEX receipt_inspections_record_identity_key ON receipt_inspections(tenant_id,id,receiving_record_id,warehouse_id);
CREATE UNIQUE INDEX receipt_inspections_tenant_id_operation_key_key ON receipt_inspections(tenant_id,operation_key);
CREATE UNIQUE INDEX receipt_inspections_receiving_record_id_inspection_version_key ON receipt_inspections(receiving_record_id,inspection_version);
CREATE INDEX receipt_inspections_warehouse_id_status_inspected_at_idx ON receipt_inspections(warehouse_id,status,inspected_at);
ALTER TABLE qc_results ADD COLUMN receipt_inspection_id uuid;
ALTER TABLE qc_results ADD CONSTRAINT qc_results_inspection_fkey FOREIGN KEY(tenant_id,receipt_inspection_id,receiving_record_id,warehouse_id) REFERENCES receipt_inspections(tenant_id,id,receiving_record_id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION orca_asn_qc_allowed(warehouse uuid, operation text) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM' AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND current_setting('app.orca_action',true)='asn_qc.'||operation AND operation IN ('read','create')
 AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid AND public.orca_warehouse_allowed(warehouse)
 AND public.orca_has_platform_role(CASE WHEN operation='create' THEN ARRAY['WAREHOUSE_STAFF'] ELSE ARRAY['WAREHOUSE_STAFF','WAREHOUSE_MANAGER'] END);
$$;
CREATE FUNCTION orca_asn_qc_context(warehouse uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.orca_asn_qc_allowed(warehouse,'read') OR public.orca_asn_qc_allowed(warehouse,'create');
$$;
CREATE FUNCTION orca_asn_qc_lot_allowed(seller uuid,lot uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT coalesce(public.orca_asn_qc_context(nullif(current_setting('app.warehouse',true),'')::uuid),false) THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.receiving_records WHERE tenant_id=seller AND lot_id=lot AND count_id IS NOT NULL AND public.orca_asn_qc_context(warehouse_id));
END $$;
CREATE FUNCTION orca_asn_qc_product_allowed(seller uuid,product uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT coalesce(public.orca_asn_qc_context(nullif(current_setting('app.warehouse',true),'')::uuid),false) THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.product_lots WHERE tenant_id=seller AND product_id=product AND public.orca_asn_qc_lot_allowed(tenant_id,id));
END $$;
ALTER TABLE receipt_inspections ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipt_inspections FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read ON receipt_inspections FOR SELECT USING(orca_asn_qc_context(warehouse_id));
CREATE POLICY orca_read_guard ON receipt_inspections AS RESTRICTIVE FOR SELECT USING(orca_asn_qc_context(warehouse_id));
CREATE POLICY orca_create ON receipt_inspections FOR INSERT WITH CHECK(orca_asn_qc_allowed(warehouse_id,'create'));
CREATE POLICY orca_create_guard ON receipt_inspections AS RESTRICTIVE FOR INSERT WITH CHECK(orca_asn_qc_allowed(warehouse_id,'create'));
CREATE POLICY orca_update_guard ON receipt_inspections AS RESTRICTIVE FOR UPDATE USING(false) WITH CHECK(false);
CREATE POLICY orca_delete_guard ON receipt_inspections AS RESTRICTIVE FOR DELETE USING(false);
DO $$ DECLARE p record; t text; predicate text; BEGIN
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts','inbound_lines','receiving_records','qc_results','receipt_evidence','product_lots','products','warehouses'] LOOP
  predicate='public.orca_asn_qc_context(warehouse_id)';
  IF t='warehouses' THEN predicate='public.orca_asn_qc_context(id)';
  ELSIF t='product_lots' THEN predicate='public.orca_asn_qc_lot_allowed(tenant_id,id)';
  ELSIF t='products' THEN predicate='public.orca_asn_qc_product_allowed(tenant_id,id)'; END IF;
  IF t='inbound_shipments' THEN predicate=predicate||' AND status NOT IN (''DRAFT'',''SUBMITTED'',''CANCELLED'')'; END IF;
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression FROM pg_policy WHERE polrelid=t::regclass AND polcmd='r' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR (%s))',p.polname,t,p.expression,predicate);
  END LOOP;
  IF t='products' THEN EXECUTE format('CREATE POLICY orca_qc_read ON products FOR SELECT USING (%s)',predicate); END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts','receiving_records'] LOOP
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid=t::regclass AND polcmd='w' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR public.orca_asn_qc_allowed(warehouse_id,''create'')) WITH CHECK ((%s) OR public.orca_asn_qc_allowed(warehouse_id,''create''))',p.polname,t,p.expression,p.checked);
  END LOOP;
 END LOOP;
 FOR p IN SELECT polname,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid='qc_results'::regclass AND polcmd='a' LOOP
  EXECUTE format('ALTER POLICY %I ON qc_results WITH CHECK ((%s) OR public.orca_asn_qc_allowed(warehouse_id,''create''))',p.polname,p.checked);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT SELECT,INSERT ON receipt_inspections TO app_user; END IF;
END $$;
CREATE FUNCTION orca_qc_proposal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rec public.receiving_records; header public.inbound_receipts; asn public.inbound_shipments; lot public.product_lots; sku public.products; day date; duration integer;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'QC proposals are immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO rec FROM public.receiving_records WHERE id=NEW.receiving_record_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 SELECT * INTO header FROM public.inbound_receipts WHERE id=rec.receipt_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 SELECT * INTO asn FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
 IF NOT coalesce(public.orca_asn_qc_allowed(NEW.warehouse_id,'create'),false) OR rec.count_id IS NULL OR rec.qc_state<>'PENDING' OR header.status IS DISTINCT FROM 'RECEIVING' OR asn.status NOT IN ('ARRIVED','RECEIVING') OR NEW.status<>'PROPOSED'
 OR NEW.inspected_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid OR NEW.inspected_at<rec.received_at
 OR NEW.receipt_version<>header.version+1 OR NEW.inspection_version<>coalesce((SELECT max(inspection_version) FROM public.receipt_inspections WHERE receiving_record_id=rec.id),0)+1
 OR NEW.accepted_qty+NEW.quarantined_qty+NEW.rejected_qty<>rec.received_qty THEN RAISE EXCEPTION 'QC requires current physical evidence and Staff actor' USING ERRCODE='23514'; END IF;
 IF cardinality(NEW.photo_ids)<>(SELECT count(DISTINCT p) FROM unnest(NEW.photo_ids) p) OR EXISTS(SELECT 1 FROM unnest(NEW.photo_ids) p WHERE NOT EXISTS(SELECT 1 FROM public.receipt_evidence e WHERE e.id=p AND e.receiving_record_id=rec.id AND e.tenant_id=rec.tenant_id AND e.warehouse_id=rec.warehouse_id AND e.verified_at IS NOT NULL)) THEN
  RAISE EXCEPTION 'QC photo must be verified and belong to the counted lot' USING ERRCODE='23514';
 END IF;
 IF NEW.accepted_qty>0 THEN
  SELECT * INTO lot FROM public.product_lots WHERE id=rec.lot_id AND tenant_id=rec.tenant_id;
  SELECT * INTO sku FROM public.products WHERE id=lot.product_id AND tenant_id=rec.tenant_id;
  SELECT (rec.received_at AT TIME ZONE time_zone)::date INTO day FROM public.warehouses WHERE id=rec.warehouse_id;
  duration=coalesce(sku.shelf_life_days,lot.expires_on-lot.manufactured_on);
  IF lot.status NOT IN ('SELLABLE','NEAR_EXPIRY') OR (lot.expires_on IS NOT NULL AND lot.expires_on<=day) OR (sku.track_expiry AND (lot.expires_on IS NULL OR duration IS NULL OR duration<=0 OR (lot.expires_on-day)*100<duration*sku.min_inbound_shelf_life_pct)) THEN
   RAISE EXCEPTION 'Ineligible goods cannot be proposed as accepted' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_qc_proposal_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_inspections FOR EACH ROW EXECUTE FUNCTION orca_qc_proposal_guard();
CREATE FUNCTION orca_qc_parent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.orca_action',true) IS DISTINCT FROM 'asn_qc.create' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='inbound_shipments' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN RAISE EXCEPTION 'QC may lock but never mutate ASN state' USING ERRCODE='23514';
 ELSIF TG_TABLE_NAME='inbound_receipts' THEN
  IF (to_jsonb(NEW)-'version'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'version'-'updated_at') OR NEW.version<>OLD.version+1 OR NOT EXISTS(SELECT 1 FROM receipt_inspections i JOIN receiving_records r ON r.id=i.receiving_record_id WHERE r.receipt_id=NEW.id AND i.receipt_version=NEW.version AND i.status='PROPOSED') THEN RAISE EXCEPTION 'QC may only advance receipt revision' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='receiving_records' THEN
  IF (to_jsonb(NEW)-'qc_state'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'qc_state'-'updated_at') OR OLD.qc_state<>'PENDING' OR NEW.qc_state<>'REVIEW_REQUIRED' OR NOT EXISTS(SELECT 1 FROM receipt_inspections WHERE receiving_record_id=NEW.id AND status='PROPOSED') THEN RAISE EXCEPTION 'QC proposals do not approve or rewrite count disposition' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_qc_asn_guard BEFORE UPDATE ON inbound_shipments FOR EACH ROW EXECUTE FUNCTION orca_qc_parent_guard();
CREATE TRIGGER orca_qc_receipt_guard BEFORE UPDATE ON inbound_receipts FOR EACH ROW EXECUTE FUNCTION orca_qc_parent_guard();
CREATE TRIGGER orca_qc_record_guard BEFORE UPDATE ON receiving_records FOR EACH ROW EXECUTE FUNCTION orca_qc_parent_guard();
CREATE FUNCTION orca_qc_finding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE inspection public.receipt_inspections; expected_qty integer; photo_key text;
BEGIN
 IF TG_OP<>'INSERT' AND OLD.receipt_inspection_id IS NOT NULL THEN RAISE EXCEPTION 'Submitted QC findings are immutable' USING ERRCODE='23514'; END IF;
 IF NEW.receipt_inspection_id IS NULL THEN
  IF current_setting('app.orca_action',true)='asn_qc.create' THEN RAISE EXCEPTION 'QC findings require proposal provenance' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO inspection FROM public.receipt_inspections WHERE id=NEW.receipt_inspection_id AND receiving_record_id=NEW.receiving_record_id AND warehouse_id=NEW.warehouse_id AND tenant_id=NEW.tenant_id;
 expected_qty=CASE NEW.condition_code WHEN 'ACCEPTED' THEN inspection.accepted_qty WHEN 'QUARANTINED' THEN inspection.quarantined_qty WHEN 'REJECTED' THEN inspection.rejected_qty END;
 SELECT object_key INTO photo_key FROM public.receipt_evidence WHERE id=inspection.photo_ids[1];
 IF NOT coalesce(public.orca_asn_qc_allowed(NEW.warehouse_id,'create'),false) OR inspection.id IS NULL OR expected_qty IS DISTINCT FROM NEW.qty OR NEW.inspection_version<>inspection.inspection_version OR NEW.status<>'PROPOSED' OR NEW.reviewed_by_platform_user_id IS NOT NULL OR NEW.inspected_by_platform_user_id<>inspection.inspected_by_platform_user_id OR NEW.reason<>inspection.reason OR NEW.evidence_key IS DISTINCT FROM photo_key THEN
  RAISE EXCEPTION 'QC findings must match the immutable Staff proposal' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_qc_finding_guard BEFORE INSERT OR UPDATE OR DELETE ON qc_results FOR EACH ROW EXECUTE FUNCTION orca_qc_finding_guard();
CREATE FUNCTION orca_qc_sum_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE total bigint; rec public.receiving_records; BEGIN
 SELECT * INTO rec FROM public.receiving_records WHERE id=NEW.receiving_record_id;
 SELECT coalesce(sum(qty),0) INTO total FROM public.qc_results WHERE receipt_inspection_id=NEW.id;
 IF total<>NEW.accepted_qty+NEW.quarantined_qty+NEW.rejected_qty OR rec.qc_state IS DISTINCT FROM 'REVIEW_REQUIRED' OR coalesce((SELECT version FROM public.inbound_receipts WHERE id=rec.receipt_id),0)<NEW.receipt_version THEN RAISE EXCEPTION 'QC findings must partition the full actual count and advance the receipt revision' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER orca_qc_sum_guard AFTER INSERT ON receipt_inspections DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_qc_sum_guard();
COMMIT;
