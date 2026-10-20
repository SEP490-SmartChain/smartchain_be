BEGIN;
SET LOCAL lock_timeout='3s';

-- UC-158 does not grant the broad optional-AI/assistant resource to Staff.
CREATE FUNCTION orca_receipt_ai_allowed(warehouse uuid, operation text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND current_setting('app.orca_action',true)='receipt_ai.'||operation
 AND operation IN ('read','create','update')
 AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
 AND EXISTS(SELECT 1 FROM public.platform_user_warehouses a
   WHERE a.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
   AND a.warehouse_id=warehouse AND a.revoked_at IS NULL);
$$;
CREATE FUNCTION orca_receipt_ai_context(warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.orca_receipt_ai_allowed(warehouse,'read') OR public.orca_receipt_ai_allowed(warehouse,'create') OR public.orca_receipt_ai_allowed(warehouse,'update');
$$;

CREATE FUNCTION orca_receipt_ai_row(warehouse uuid, proposal jsonb, operation text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT (CASE WHEN operation='read' THEN public.orca_receipt_ai_context(warehouse)
 WHEN operation='update' THEN public.orca_receipt_ai_allowed(warehouse,'update') OR public.orca_receipt_ai_allowed(warehouse,'create')
 ELSE public.orca_receipt_ai_allowed(warehouse,operation) END)
 AND proposal->>'actorId'=current_setting('app.platform_user',true);
$$;

DO $$ DECLARE p record; t text; predicate text; operation text; guarded text; BEGIN
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts','inbound_lines','receipt_counts','receipt_evidence','warehouses','products'] LOOP
   IF t='warehouses' THEN predicate='public.orca_receipt_ai_context(id)';
   ELSIF t='products' THEN predicate='public.orca_receipt_ai_product(tenant_id,id)';
   ELSE predicate='public.orca_receipt_ai_context(warehouse_id)'; END IF;
   -- The product helper is created below, after the other parent read policies.
   IF t='products' THEN CONTINUE; END IF;
   IF t='receipt_evidence' THEN predicate=predicate||' AND uploaded_by_platform_user_id=nullif(current_setting(''app.platform_user'',true),'''')::uuid'; END IF;
   FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) q FROM pg_policy WHERE polrelid=t::regclass AND polcmd='r' LOOP
     EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR (%s))',p.polname,t,p.q,predicate);
   END LOOP;
 END LOOP;
 -- Parent locks only; the trigger rejects every actual metadata mutation.
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts'] LOOP
   FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) q,pg_get_expr(polwithcheck,polrelid) c FROM pg_policy WHERE polrelid=t::regclass AND polcmd='w' LOOP
     EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR public.orca_receipt_ai_context(warehouse_id)) WITH CHECK ((%s) OR public.orca_receipt_ai_context(warehouse_id))',p.polname,t,p.q,p.c);
   END LOOP;
 END LOOP;
 -- Purpose-specific policies exclude legacy generic AI access for these rows.
 FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) q,pg_get_expr(polwithcheck,polrelid) c FROM pg_policy WHERE polrelid='ai_suggestions'::regclass LOOP
   operation=CASE p.polcmd WHEN 'r' THEN 'read' WHEN 'a' THEN 'create' WHEN 'w' THEN 'update' ELSE 'delete' END;
   guarded=CASE WHEN operation='delete' THEN 'false' ELSE format('public.orca_receipt_ai_row(warehouse_id,proposal,%L)',operation) END;
   IF p.q IS NOT NULL THEN
     EXECUTE format('ALTER POLICY %I ON ai_suggestions USING (CASE WHEN source_ref_type=''RECEIPT_PACKAGING'' THEN %s ELSE (%s) END)',p.polname,guarded,p.q);
   END IF;
   IF p.c IS NOT NULL THEN
     EXECUTE format('ALTER POLICY %I ON ai_suggestions WITH CHECK (CASE WHEN source_ref_type=''RECEIPT_PACKAGING'' THEN %s ELSE (%s) END)',p.polname,guarded,p.c);
   END IF;
 END LOOP;
END $$;

CREATE FUNCTION orca_receipt_ai_product(seller uuid, product uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.orca_receipt_ai_context(nullif(current_setting('app.warehouse',true),'')::uuid)
 AND EXISTS(SELECT 1 FROM public.inbound_lines l JOIN public.inbound_receipts r
 ON r.inbound_shipment_id=l.inbound_shipment_id AND r.tenant_id=l.tenant_id AND r.warehouse_id=l.warehouse_id
 WHERE l.tenant_id=seller AND l.product_id=product AND l.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid);
$$;
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) q FROM pg_policy WHERE polrelid='products'::regclass AND polcmd='r' LOOP
   EXECUTE format('ALTER POLICY %I ON products USING ((%s) OR public.orca_receipt_ai_product(tenant_id,id))',p.polname,p.q);
 END LOOP;
END $$;

CREATE FUNCTION orca_receipt_ai_parent_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF split_part(current_setting('app.orca_action',true),'.',1)='receipt_ai' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
 RAISE EXCEPTION 'Packaging assistance cannot change physical receipt metadata' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER receipt_ai_parent_lock BEFORE UPDATE ON inbound_receipts FOR EACH ROW EXECUTE FUNCTION orca_receipt_ai_parent_lock_guard();
CREATE TRIGGER receipt_ai_asn_lock BEFORE UPDATE ON inbound_shipments FOR EACH ROW EXECUTE FUNCTION orca_receipt_ai_parent_lock_guard();

-- Integrity checks use a fixed-search-path trigger, not a request-path RLS bypass.
CREATE FUNCTION orca_receipt_ai_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.inbound_receipts; l public.inbound_lines; e public.receipt_evidence;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF TG_OP='DELETE' THEN
   IF OLD.source_ref_type='RECEIPT_PACKAGING' THEN RAISE EXCEPTION 'Packaging suggestion evidence is retained' USING ERRCODE='42501'; END IF;
   RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' AND OLD.source_ref_type='RECEIPT_PACKAGING' AND NEW.source_ref_type<>OLD.source_ref_type THEN
   RAISE EXCEPTION 'Suggestion purpose is immutable' USING ERRCODE='42501'; END IF;
 IF NEW.source_ref_type<>'RECEIPT_PACKAGING' THEN RETURN NEW; END IF;
 IF NOT coalesce(public.orca_receipt_ai_allowed(NEW.warehouse_id,CASE WHEN TG_OP='INSERT' OR current_setting('app.orca_action',true)='receipt_ai.create' THEN 'create' ELSE 'update' END),false)
 OR NEW.proposal->>'actorId' IS DISTINCT FROM actor::text OR NEW.tenant_id IS NULL OR NEW.warehouse_id IS NULL
 OR NEW.applied_business_operation_ref IS NOT NULL OR NEW.proposal->>'v' IS DISTINCT FROM '1'
 OR NOT (NEW.proposal ?& ARRAY['v','state','actorId','asnId','inboundLineId','evidenceId','evidenceSha256','receiptVersion','receivingRound','sourceVersion','requestHash'])
 OR NOT (NEW.proposal->>'requestHash' ~ '^[a-f0-9]{64}$')
 OR jsonb_typeof(NEW.proposal)<>'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(NEW.proposal) k WHERE k<>ALL(ARRAY['v','state','actorId','asnId','inboundLineId','evidenceId','evidenceSha256','receiptVersion','receivingRound','sourceVersion','requestHash','inferenceId','result','reason','accepted'])) THEN
 RAISE EXCEPTION 'Invalid scoped packaging suggestion' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM public.inbound_receipts WHERE id=NEW.source_ref_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR SHARE;
 SELECT * INTO l FROM public.inbound_lines WHERE id=(NEW.proposal->>'inboundLineId')::uuid AND inbound_shipment_id=r.inbound_shipment_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 SELECT * INTO e FROM public.receipt_evidence WHERE id=(NEW.proposal->>'evidenceId')::uuid AND receipt_id=r.id AND receiving_record_id IS NULL
 AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id AND uploaded_by_platform_user_id=actor AND verified_at IS NOT NULL AND deleted_at IS NULL;
 IF r.id IS NULL OR l.id IS NULL OR e.id IS NULL OR r.status<>'RECEIVING' OR r.version IS DISTINCT FROM (NEW.proposal->>'receiptVersion')::int
 OR r.receiving_round IS DISTINCT FROM (NEW.proposal->>'receivingRound')::int OR e.receiving_round<>r.receiving_round
 OR e.sha256 IS DISTINCT FROM NEW.proposal->>'evidenceSha256' OR e.content_type NOT IN ('image/png','image/jpeg','image/webp') OR e.file_size_bytes>4194304
 OR NOT EXISTS(SELECT 1 FROM public.inbound_shipments a WHERE a.id=r.inbound_shipment_id AND a.id=(NEW.proposal->>'asnId')::uuid AND a.status IN ('ARRIVED','RECEIVING'))
 OR EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=r.id AND c.inbound_line_id=l.id AND c.receiving_round=r.receiving_round) THEN
 RAISE EXCEPTION 'Current open receiving source is required' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
   IF NEW.status::text<>'PENDING' OR NEW.proposal->>'state'<>'RUNNING' OR NEW.model_version<>'NOT_INFERRED' OR NEW.confidence<>0
   OR NEW.reviewed_at IS NOT NULL OR NEW.reviewed_by_owner_ref IS NOT NULL OR NEW.proposal ?| ARRAY['result','accepted','inferenceId','reason'] THEN
   RAISE EXCEPTION 'Inference must first claim an unreviewed operation' USING ERRCODE='23514'; END IF;
 ELSE
   IF (to_jsonb(NEW)-ARRAY['proposal','model_version','confidence','status','reviewed_at','reviewed_by_owner_ref','updated_at']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['proposal','model_version','confidence','status','reviewed_at','reviewed_by_owner_ref','updated_at'])
   OR (NEW.proposal-ARRAY['state','result','inferenceId','reason','accepted']) IS DISTINCT FROM (OLD.proposal-ARRAY['state','result','inferenceId','reason','accepted']) THEN
   RAISE EXCEPTION 'Suggestion source is immutable' USING ERRCODE='42501'; END IF;
   IF OLD.status::text='PENDING' AND OLD.proposal->>'state'='RUNNING' THEN
     IF current_setting('app.orca_action',true)<>'receipt_ai.create' OR NEW.status::text<>'PENDING' OR NEW.proposal->>'state' NOT IN ('READY','FALLBACK') OR NEW.reviewed_at IS NOT NULL OR NEW.reviewed_by_owner_ref IS NOT NULL OR NEW.proposal ? 'accepted' THEN
     RAISE EXCEPTION 'Inference results cannot accept themselves' USING ERRCODE='23514'; END IF;
   ELSIF OLD.status::text='PENDING' AND OLD.proposal->>'state'='READY' THEN
     IF current_setting('app.orca_action',true)<>'receipt_ai.update' OR NEW.status::text<>'ACCEPTED' OR NEW.reviewed_by_owner_ref IS DISTINCT FROM 'platform:'||actor::text OR NEW.reviewed_at IS NULL
     OR (NEW.proposal-'accepted') IS DISTINCT FROM OLD.proposal OR NEW.model_version IS DISTINCT FROM OLD.model_version OR NEW.confidence IS DISTINCT FROM OLD.confidence
     OR jsonb_typeof(NEW.proposal->'accepted') IS DISTINCT FROM 'object' THEN
     RAISE EXCEPTION 'Human review must retain original model evidence' USING ERRCODE='23514'; END IF;
   ELSE RAISE EXCEPTION 'Terminal packaging evidence is immutable' USING ERRCODE='42501'; END IF;
 END IF;
 IF NEW.proposal->>'state'='READY' THEN
   IF NEW.model_version='NOT_INFERRED' OR length(NEW.model_version)=0 OR NEW.confidence<0 OR NEW.confidence>1
   OR jsonb_typeof(NEW.proposal->'result') IS DISTINCT FROM 'object'
   OR NOT coalesce(NEW.proposal->'result' ?& ARRAY['lotText','expiryText'],false)
   OR (SELECT count(*) FROM jsonb_object_keys(NEW.proposal->'result'))<>2
   OR NOT coalesce(NEW.proposal->>'inferenceId' ~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$',false)
   OR NEW.proposal ? 'reason'
   OR EXISTS(SELECT 1 FROM jsonb_each(NEW.proposal->'result') t WHERE jsonb_typeof(t.value) NOT IN ('string','null') OR length(t.value#>>'{}')>100) THEN
   RAISE EXCEPTION 'Bounded raw model evidence required' USING ERRCODE='23514'; END IF;
 ELSIF NEW.proposal->>'state'='FALLBACK' THEN
   IF NOT coalesce(NEW.proposal->>'reason' IN ('DISABLED','QUOTA_EXCEEDED','UNAVAILABLE'),false) OR NEW.model_version<>'NOT_INFERRED' OR NEW.confidence<>0 OR NEW.proposal ?| ARRAY['result','inferenceId','accepted'] THEN
   RAISE EXCEPTION 'Manual fallback cannot contain a model decision' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.status::text='ACCEPTED' AND (
   NOT coalesce(NEW.proposal->'accepted' ?& ARRAY['lotCode','manufacturedOn','expiresOn','requiresQuarantine'],false)
   OR (SELECT count(*) FROM jsonb_object_keys(NEW.proposal->'accepted'))<>4
   OR jsonb_typeof(NEW.proposal->'accepted'->'requiresQuarantine') IS DISTINCT FROM 'boolean'
 ) THEN RAISE EXCEPTION 'Explicit reviewed values required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER receipt_ai_integrity BEFORE INSERT OR UPDATE OR DELETE ON ai_suggestions FOR EACH ROW EXECUTE FUNCTION orca_receipt_ai_guard();
CREATE INDEX receipt_ai_source_idx ON ai_suggestions(warehouse_id,source_ref_id,created_at) WHERE source_ref_type='RECEIPT_PACKAGING';
COMMIT;
