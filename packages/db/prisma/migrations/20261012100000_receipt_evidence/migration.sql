BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE receipt_evidence (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL,
 receiving_record_id uuid NOT NULL, uploaded_by_platform_user_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 operation_key uuid NOT NULL, object_key text NOT NULL UNIQUE,
 content_type text NOT NULL CHECK(content_type IN ('image/png','image/jpeg','image/webp')),
 file_size_bytes integer NOT NULL CHECK(file_size_bytes BETWEEN 12 AND 5242880),
 sha256 varchar(64) NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
 created_at timestamptz(6) NOT NULL DEFAULT now(), verified_at timestamptz(6),
 UNIQUE(tenant_id,operation_key),
 FOREIGN KEY(tenant_id,receiving_record_id,warehouse_id) REFERENCES receiving_records(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK(verified_at IS NULL OR verified_at>=created_at)
);
CREATE INDEX receipt_evidence_record_created_idx ON receipt_evidence(receiving_record_id,created_at);

CREATE FUNCTION orca_asn_evidence_allowed(warehouse uuid, operation text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true)='asn_evidence.'||operation
  AND nullif(current_setting('app.seller_user',true),'') IS NULL
  AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
  AND public.orca_has_platform_role(CASE WHEN operation='read' THEN ARRAY['WAREHOUSE_STAFF','WAREHOUSE_MANAGER'] ELSE ARRAY['WAREHOUSE_STAFF'] END)
  AND operation IN ('read','create','update') AND public.orca_warehouse_allowed(warehouse);
$$;
CREATE FUNCTION orca_asn_evidence_context(warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.orca_asn_evidence_allowed(warehouse,'read') OR public.orca_asn_evidence_allowed(warehouse,'create') OR public.orca_asn_evidence_allowed(warehouse,'update');
$$;

ALTER TABLE receipt_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipt_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read ON receipt_evidence FOR SELECT USING(orca_asn_evidence_context(warehouse_id));
CREATE POLICY orca_read_guard ON receipt_evidence AS RESTRICTIVE FOR SELECT USING(orca_asn_evidence_context(warehouse_id));
CREATE POLICY orca_create ON receipt_evidence FOR INSERT WITH CHECK(orca_asn_evidence_allowed(warehouse_id,'create'));
CREATE POLICY orca_create_guard ON receipt_evidence AS RESTRICTIVE FOR INSERT WITH CHECK(orca_asn_evidence_allowed(warehouse_id,'create'));
CREATE POLICY orca_update ON receipt_evidence FOR UPDATE USING(orca_asn_evidence_allowed(warehouse_id,'update')) WITH CHECK(orca_asn_evidence_allowed(warehouse_id,'update'));
CREATE POLICY orca_update_guard ON receipt_evidence AS RESTRICTIVE FOR UPDATE USING(orca_asn_evidence_allowed(warehouse_id,'update')) WITH CHECK(orca_asn_evidence_allowed(warehouse_id,'update'));
CREATE POLICY orca_delete_guard ON receipt_evidence AS RESTRICTIVE FOR DELETE USING(false);
DO $$ DECLARE p record; t text; predicate text; BEGIN
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts','receiving_records'] LOOP
  predicate='public.orca_asn_evidence_context(warehouse_id)';
  IF t='inbound_shipments' THEN predicate=predicate||' AND status NOT IN (''DRAFT'',''SUBMITTED'',''CANCELLED'')'; END IF;
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression FROM pg_policy WHERE polrelid=t::regclass AND polcmd='r' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR (%s))',p.polname,t,p.expression,predicate);
  END LOOP;
 END LOOP;
 -- Row locks use UPDATE policies in PostgreSQL. These grants permit locks only;
 -- the trigger below rejects every actual ASN/header mutation in a photo context.
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts'] LOOP
  predicate='(public.orca_asn_evidence_allowed(warehouse_id,''create'') OR public.orca_asn_evidence_allowed(warehouse_id,''update''))';
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid=t::regclass AND polcmd='w' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR (%s)) WITH CHECK ((%s) OR (%s))',p.polname,t,p.expression,predicate,p.checked,predicate);
  END LOOP;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT SELECT,INSERT,UPDATE ON receipt_evidence TO app_user; END IF;
END $$;

CREATE FUNCTION orca_receipt_evidence_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.orca_action',true) IN ('asn_evidence.create','asn_evidence.update') AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
  RAISE EXCEPTION 'Photo operations may lock but never change the ASN or receipt header' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_receipt_evidence_asn_lock BEFORE UPDATE ON inbound_shipments FOR EACH ROW EXECUTE FUNCTION orca_receipt_evidence_lock_guard();
CREATE TRIGGER orca_receipt_evidence_header_lock BEFORE UPDATE ON inbound_receipts FOR EACH ROW EXECUTE FUNCTION orca_receipt_evidence_lock_guard();

CREATE FUNCTION orca_receipt_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rec public.receiving_records; receipt public.inbound_receipts; asn public.inbound_shipments;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid; expected_key text;
BEGIN
 SELECT * INTO rec FROM public.receiving_records WHERE id=NEW.receiving_record_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 SELECT * INTO receipt FROM public.inbound_receipts WHERE id=rec.receipt_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 SELECT * INTO asn FROM public.inbound_shipments WHERE id=receipt.inbound_shipment_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 expected_key='tenants/'||NEW.tenant_id::text||'/warehouses/'||NEW.warehouse_id::text||'/receipts/'||receipt.id::text||'/records/'||NEW.receiving_record_id::text||'/evidence/'||NEW.id::text||
  CASE NEW.content_type WHEN 'image/png' THEN '.png' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/webp' THEN '.webp' END;
 IF rec.count_id IS NULL OR receipt.status IS DISTINCT FROM 'RECEIVING' OR asn.status NOT IN ('ARRIVED','RECEIVING') OR rec.qc_state='APPROVED'
  OR NEW.uploaded_by_platform_user_id IS DISTINCT FROM actor OR NEW.object_key IS DISTINCT FROM expected_key THEN
  RAISE EXCEPTION 'Evidence requires an open counted record and its assigned uploader' USING ERRCODE='23514';
 END IF;
 IF TG_OP='INSERT' THEN
  IF NOT coalesce(public.orca_asn_evidence_allowed(NEW.warehouse_id,'create'),false) OR NEW.verified_at IS NOT NULL
   OR (SELECT count(*) FROM public.receipt_evidence WHERE receiving_record_id=NEW.receiving_record_id)>=10 THEN
   RAISE EXCEPTION 'An upload intent must be unverified and within the record photo limit' USING ERRCODE='23514';
  END IF;
 ELSE
  IF NOT coalesce(public.orca_asn_evidence_allowed(NEW.warehouse_id,'update'),false) OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
   OR (to_jsonb(NEW)-'verified_at') IS DISTINCT FROM (to_jsonb(OLD)-'verified_at') THEN
   RAISE EXCEPTION 'Evidence metadata is immutable; only the uploader can confirm it once' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_receipt_evidence_guard BEFORE INSERT OR UPDATE ON receipt_evidence FOR EACH ROW EXECUTE FUNCTION orca_receipt_evidence_guard();
COMMIT;
