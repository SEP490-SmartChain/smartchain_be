BEGIN;
SET LOCAL lock_timeout='3s';

CREATE TABLE receipt_counts (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id),
 warehouse_id uuid NOT NULL REFERENCES warehouses(id), receipt_id uuid NOT NULL,
 inbound_line_id uuid NOT NULL, received_qty integer NOT NULL,
 operation_key uuid NOT NULL, payload_hash varchar(64) NOT NULL,
 counted_by_platform_user_id uuid NOT NULL REFERENCES platform_users(id),
 counted_at timestamptz(6) NOT NULL, receipt_version integer NOT NULL,
 CONSTRAINT receipt_count_quantity CHECK(received_qty BETWEEN 0 AND 1000000 AND receipt_version>1),
 CONSTRAINT receipt_count_hash CHECK(payload_hash ~ '^[0-9a-f]{64}$'),
 UNIQUE(tenant_id,id,warehouse_id), UNIQUE(tenant_id,operation_key),
 UNIQUE(receipt_id,inbound_line_id),
 FOREIGN KEY(tenant_id,receipt_id,warehouse_id) REFERENCES inbound_receipts(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(tenant_id,inbound_line_id,warehouse_id) REFERENCES inbound_lines(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX receipt_counts_warehouse_id_counted_at_idx ON receipt_counts(warehouse_id,counted_at);
ALTER TABLE receiving_records ADD COLUMN count_id uuid;
ALTER TABLE receiving_records ADD CONSTRAINT receiving_records_count_fkey
 FOREIGN KEY(tenant_id,count_id,warehouse_id) REFERENCES receipt_counts(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE UNIQUE INDEX receiving_record_count_lot ON receiving_records(count_id,lot_id) WHERE count_id IS NOT NULL;

-- UC-38 is physical Staff work; no inventory mutation or Manager approval is granted.
CREATE FUNCTION orca_asn_count_allowed(warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true)='asn_count.create'
  AND nullif(current_setting('app.seller_user',true),'') IS NULL
  AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
  AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
  AND public.orca_warehouse_allowed(warehouse);
$$;

ALTER TABLE receipt_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipt_counts FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read ON receipt_counts FOR SELECT USING (
 orca_resource_allowed('asn',tenant_id,warehouse_id,'read') OR orca_asn_count_allowed(warehouse_id));
CREATE POLICY orca_read_guard ON receipt_counts AS RESTRICTIVE FOR SELECT USING (
 orca_resource_allowed('asn',tenant_id,warehouse_id,'read') OR orca_asn_count_allowed(warehouse_id));
CREATE POLICY orca_create ON receipt_counts FOR INSERT WITH CHECK(orca_asn_count_allowed(warehouse_id));
CREATE POLICY orca_create_guard ON receipt_counts AS RESTRICTIVE FOR INSERT WITH CHECK(orca_asn_count_allowed(warehouse_id));
CREATE POLICY orca_update_guard ON receipt_counts AS RESTRICTIVE FOR UPDATE USING(false) WITH CHECK(false);
CREATE POLICY orca_delete_guard ON receipt_counts AS RESTRICTIVE FOR DELETE USING(false);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
  GRANT SELECT,INSERT ON receipt_counts TO app_user;
 END IF;
END $$;

-- Procedural gates return before touching inbound tables for unrelated worker contexts.
CREATE FUNCTION orca_asn_count_product_allowed(seller uuid,product uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT coalesce(public.orca_asn_count_allowed(nullif(current_setting('app.warehouse',true),'')::uuid),false) THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.inbound_lines l JOIN public.inbound_shipments s ON s.id=l.inbound_shipment_id
  WHERE l.tenant_id=seller AND l.product_id=product AND l.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
   AND s.status NOT IN ('DRAFT','SUBMITTED','CANCELLED'));
END $$;

DO $$ DECLARE p record; t text; predicate text; BEGIN
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_lines','inbound_receipts','receiving_records','warehouses','product_lots','products'] LOOP
  IF t='warehouses' THEN predicate='public.orca_asn_count_allowed(id)';
  ELSIF t='product_lots' THEN predicate='public.orca_asn_count_product_allowed(tenant_id,product_id)';
  ELSIF t='products' THEN predicate='public.orca_asn_count_product_allowed(tenant_id,id)';
  ELSE
   predicate='public.orca_asn_count_allowed(warehouse_id)';
   IF t='inbound_shipments' THEN predicate=predicate||' AND status NOT IN (''DRAFT'',''SUBMITTED'',''CANCELLED'')'; END IF;
   IF t='inbound_lines' THEN predicate=predicate||' AND EXISTS(SELECT 1 FROM inbound_shipments s WHERE s.id=inbound_shipment_id AND s.status NOT IN (''DRAFT'',''SUBMITTED'',''CANCELLED''))'; END IF;
  END IF;
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression FROM pg_policy WHERE polrelid=t::regclass AND polcmd='r' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR (%s))',p.polname,t,p.expression,predicate);
  END LOOP;
  IF t='products' THEN
   EXECUTE format('CREATE POLICY orca_count_read ON products FOR SELECT USING (%s)',predicate);
   EXECUTE format('CREATE POLICY orca_count_read_guard ON products AS RESTRICTIVE FOR SELECT USING (current_setting(''app.orca_action'',true) IS DISTINCT FROM ''asn_count.create'' OR (%s))',predicate);
  END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts'] LOOP
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid=t::regclass AND polcmd='w' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR public.orca_asn_count_allowed(warehouse_id)) WITH CHECK ((%s) OR public.orca_asn_count_allowed(warehouse_id))',p.polname,t,p.expression,p.checked);
  END LOOP;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['receiving_records','product_lots'] LOOP
  IF t='product_lots' THEN predicate='public.orca_asn_count_product_allowed(tenant_id,product_id)';
  ELSE predicate='public.orca_asn_count_allowed(warehouse_id)'; END IF;
  FOR p IN SELECT polname,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid=t::regclass AND polcmd='a' LOOP
   EXECUTE format('ALTER POLICY %I ON %I WITH CHECK ((%s) OR (%s))',p.polname,t,p.checked,predicate);
  END LOOP;
 END LOOP;
END $$;

CREATE FUNCTION orca_receipt_count_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt public.inbound_receipts; line public.inbound_lines; counted public.receipt_counts;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF TG_TABLE_NAME='receiving_records' AND TG_OP='UPDATE' THEN
  IF OLD.count_id IS NOT NULL
  AND (NEW.count_id,NEW.receipt_id,NEW.inbound_line_id,NEW.lot_id,NEW.received_qty,NEW.received_by_platform_user_id,NEW.received_at,NEW.operation_key)
   IS DISTINCT FROM (OLD.count_id,OLD.receipt_id,OLD.inbound_line_id,OLD.lot_id,OLD.received_qty,OLD.received_by_platform_user_id,OLD.received_at,OLD.operation_key) THEN
  RAISE EXCEPTION 'Count provenance is immutable; use reviewed corrections' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='receipt_counts' THEN
  SELECT * INTO receipt FROM public.inbound_receipts WHERE id=NEW.receipt_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
  SELECT * INTO line FROM public.inbound_lines WHERE id=NEW.inbound_line_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
  IF receipt.status IS DISTINCT FROM 'RECEIVING' OR line.inbound_shipment_id IS DISTINCT FROM receipt.inbound_shipment_id
   OR NEW.receipt_version<>receipt.version+1 OR NEW.counted_at<receipt.started_at
   OR NEW.counted_by_platform_user_id IS DISTINCT FROM actor OR NOT coalesce(public.orca_asn_count_allowed(NEW.warehouse_id),false) THEN
   RAISE EXCEPTION 'Count must reference current receipt, line and assigned Staff' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF current_setting('app.orca_action',true) IS DISTINCT FROM 'asn_count.create' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='inbound_shipments' THEN
  IF TG_OP<>'UPDATE' OR OLD.status NOT IN ('ARRIVED','RECEIVING') OR NEW.status<>'RECEIVING' OR NEW.version<>OLD.version+1
   OR NOT EXISTS(SELECT 1 FROM receipt_counts c JOIN inbound_receipts r ON r.id=c.receipt_id WHERE r.inbound_shipment_id=NEW.id AND c.receipt_version=r.version+1 AND c.counted_by_platform_user_id=actor)
   OR (to_jsonb(NEW)-ARRAY['status','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','updated_at']) THEN
   RAISE EXCEPTION 'Counting may only advance an arrived ASN to RECEIVING' USING ERRCODE='23514';
  END IF;
 ELSIF TG_TABLE_NAME='inbound_receipts' THEN
  IF TG_OP<>'UPDATE' OR OLD.status<>'RECEIVING' OR NEW.version<>OLD.version+1
   OR (to_jsonb(NEW)-ARRAY['version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','updated_at'])
   OR NOT EXISTS(SELECT 1 FROM receipt_counts c WHERE c.receipt_id=NEW.id AND c.receipt_version=NEW.version AND c.counted_by_platform_user_id=actor) THEN
   RAISE EXCEPTION 'Count must advance exactly one receipt revision' USING ERRCODE='23514';
  END IF;
 ELSIF TG_TABLE_NAME='receiving_records' THEN
  SELECT * INTO counted FROM public.receipt_counts WHERE id=NEW.count_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
  IF TG_OP<>'INSERT' OR counted.id IS NULL OR (NEW.receipt_id,NEW.inbound_line_id,NEW.received_by_platform_user_id,NEW.received_at)
   IS DISTINCT FROM (counted.receipt_id,counted.inbound_line_id,counted.counted_by_platform_user_id,counted.counted_at)
   OR NEW.received_qty<=0 OR NEW.accepted_qty<>0 OR NEW.rejected_qty<>0 OR NEW.quarantined_qty NOT IN (0,NEW.received_qty)
   OR NEW.qc_state<>'PENDING' OR NEW.approved_by_platform_user_id IS NOT NULL OR NEW.evidence_key IS NOT NULL
   OR NEW.operation_key IS DISTINCT FROM 'asn-count:'||counted.id::text||':'||NEW.lot_id::text THEN
   RAISE EXCEPTION 'Count creates pending lot evidence only, never approval' USING ERRCODE='23514';
  END IF;
 ELSIF TG_TABLE_NAME='product_lots' THEN
  IF TG_OP<>'INSERT' OR NEW.status NOT IN ('SELLABLE','QUARANTINE','EXPIRED') OR NEW.version<>1
   OR NEW.recall_reason IS NOT NULL OR NEW.recalled_at IS NOT NULL
   OR NOT EXISTS(SELECT 1 FROM receipt_counts c JOIN inbound_lines l ON l.id=c.inbound_line_id JOIN inbound_receipts r ON r.id=c.receipt_id
    WHERE r.status='RECEIVING' AND c.receipt_version=r.version+1 AND c.tenant_id=NEW.tenant_id AND l.product_id=NEW.product_id AND c.received_qty>0
     AND c.counted_at=NEW.first_received_at AND c.counted_by_platform_user_id=actor AND public.orca_asn_count_allowed(c.warehouse_id)) THEN
   RAISE EXCEPTION 'New lot must reference a physical count by the current Staff' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_receipt_count_guard BEFORE INSERT ON receipt_counts FOR EACH ROW EXECUTE FUNCTION orca_receipt_count_guard();
CREATE TRIGGER orca_receipt_count_asn BEFORE INSERT OR UPDATE ON inbound_shipments FOR EACH ROW EXECUTE FUNCTION orca_receipt_count_guard();
CREATE TRIGGER orca_receipt_count_header BEFORE INSERT OR UPDATE ON inbound_receipts FOR EACH ROW EXECUTE FUNCTION orca_receipt_count_guard();
CREATE TRIGGER orca_receipt_count_record BEFORE INSERT OR UPDATE ON receiving_records FOR EACH ROW EXECUTE FUNCTION orca_receipt_count_guard();
CREATE TRIGGER orca_receipt_count_lot BEFORE INSERT OR UPDATE ON product_lots FOR EACH ROW EXECUTE FUNCTION orca_receipt_count_guard();

CREATE FUNCTION orca_receipt_count_sum_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE count_ref uuid; counted public.receipt_counts; header_version integer; total bigint;
BEGIN
 IF TG_TABLE_NAME='receipt_counts' THEN count_ref=NEW.id;
 ELSIF TG_OP='DELETE' THEN count_ref=OLD.count_id;
 ELSE count_ref=NEW.count_id; END IF;
 IF count_ref IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO counted FROM public.receipt_counts WHERE id=count_ref;
 IF counted.id IS NULL THEN RETURN NULL; END IF;
 SELECT version INTO header_version FROM public.inbound_receipts WHERE id=counted.receipt_id;
 SELECT coalesce(sum(received_qty),0) INTO total FROM public.receiving_records WHERE count_id=count_ref;
 IF total<>counted.received_qty OR header_version<counted.receipt_version THEN
  RAISE EXCEPTION 'Actual count, lot quantities and receipt revision must commit together' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER orca_receipt_count_sum AFTER INSERT ON receipt_counts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_receipt_count_sum_guard();
CREATE CONSTRAINT TRIGGER orca_receiving_count_sum AFTER INSERT OR UPDATE OR DELETE ON receiving_records DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_receipt_count_sum_guard();

CREATE FUNCTION orca_asn_count_outbox_allowed(event_type text,aggregate_type text,aggregate uuid,seller uuid,warehouse uuid,owner_scope text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT coalesce(public.orca_asn_count_allowed(warehouse),false) THEN RETURN false; END IF;
 RETURN event_type='receipt.counted' AND aggregate_type='receipt_count' AND owner_scope='TENANT'
  AND EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.id=aggregate AND c.tenant_id=seller AND c.warehouse_id=warehouse
   AND c.counted_by_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid);
END $$;
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid='outbox_events'::regclass AND polcmd='a' LOOP
  EXECUTE format('ALTER POLICY %I ON outbox_events WITH CHECK ((%s) OR public.orca_asn_count_outbox_allowed(type,aggregate_type,aggregate_id,tenant_id,warehouse_id,owner_scope::text))',p.polname,p.checked);
 END LOOP;
END $$;
COMMIT;
