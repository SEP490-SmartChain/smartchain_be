BEGIN;
SET LOCAL lock_timeout='3s';

CREATE TABLE receipt_carton_confirmations (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL,
 review_id uuid NOT NULL UNIQUE,
 actual_carton_count integer NOT NULL CHECK(actual_carton_count BETWEEN 0 AND 1000000),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 1000),
 operation_key uuid NOT NULL, payload_hash varchar(64) NOT NULL CHECK(payload_hash ~ '^[a-f0-9]{64}$'),
 confirmed_by_platform_user_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT,
 confirmed_at timestamptz(6) NOT NULL, billing_source jsonb NOT NULL DEFAULT '{}',
 source_event_id uuid NOT NULL UNIQUE REFERENCES outbox_events(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(tenant_id,review_id,warehouse_id) REFERENCES receipt_reviews(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 UNIQUE(tenant_id,operation_key), UNIQUE(tenant_id,review_id,warehouse_id)
);
CREATE INDEX receipt_carton_confirmations_warehouse_id_confirmed_at_idx ON receipt_carton_confirmations(warehouse_id,confirmed_at);
CREATE UNIQUE INDEX receipt_carton_billing_intent_key ON outbox_events(tenant_id,aggregate_id)
 WHERE type='billing.service_requested' AND payload->>'refType'='RECEIPT_CARTONS';

-- A private trigger captures contract identity; warehouse roles cannot select financial tables.
CREATE FUNCTION orca_receipt_carton_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE review public.receipt_reviews; receipt public.inbound_receipts; contract uuid; actual bigint; day date;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Physical carton confirmation is immutable' USING ERRCODE='42501'; END IF;
 IF NOT coalesce(public.orca_asn_review_allowed(NEW.warehouse_id,'create'),false)
  OR NEW.confirmed_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
  OR NEW.billing_source IS DISTINCT FROM '{}'::jsonb THEN
  RAISE EXCEPTION 'Assigned Manager confirmation is required' USING ERRCODE='42501'; END IF;
 SELECT * INTO review FROM public.receipt_reviews WHERE id=NEW.review_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 SELECT * INTO receipt FROM public.inbound_receipts WHERE id=review.receipt_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR SHARE;
 SELECT coalesce(sum(received_qty),0) INTO actual FROM public.receipt_counts WHERE receipt_id=receipt.id AND receiving_round=review.receiving_round;
 IF review.id IS NULL OR review.decision<>'APPROVE' OR receipt.status<>'APPROVED' OR receipt.version<>review.receipt_version
  OR receipt.receiving_round<>review.receiving_round OR NEW.confirmed_at<review.reviewed_at OR NEW.confirmed_at>clock_timestamp()+interval '5 seconds'
  OR (actual>0 AND NEW.actual_carton_count=0) THEN
  RAISE EXCEPTION 'Current approved physical receipt is required' USING ERRCODE='23514'; END IF;
 day=(NEW.confirmed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
 SELECT c.id INTO contract FROM public.tenants t JOIN public.seller_contracts c ON c.id=t.current_contract_id AND c.tenant_id=t.id
  WHERE t.id=NEW.tenant_id AND c.status IN ('ACCEPTED','CONFIRMED','TERMINATING','TERMINATED') AND c.effective_from<=day
  AND (c.effective_to IS NULL OR c.effective_to>=day) FOR SHARE OF t,c;
 IF contract IS NULL THEN RAISE EXCEPTION 'Receipt contract evidence is unavailable' USING ERRCODE='23514'; END IF;
 NEW.billing_source=jsonb_build_object('tenantId',NEW.tenant_id,'type','INBOUND_CARTON','qty',NEW.actual_carton_count::text,
  'refType','RECEIPT_CARTONS','refId',NEW.id,'contractId',contract,
  'eventAt',to_char(NEW.confirmed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_receipt_carton_guard() FROM PUBLIC;
CREATE TRIGGER receipt_carton_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_carton_confirmations
 FOR EACH ROW EXECUTE FUNCTION orca_receipt_carton_guard();

-- Only a worker bound to the exact committed confirmation event can produce a fee intent.
CREATE FUNCTION orca_receipt_billing_scope(seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='receipt_billing'
 AND current_setting('app.orca_action',true)='outbox.update'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND nullif(current_setting('app.warehouse',true),'') IS NULL
 AND seller::text=current_setting('app.current_tenant',true)
 AND EXISTS(SELECT 1 FROM public.receipt_carton_confirmations c JOIN public.outbox_events e ON e.id=c.source_event_id
  WHERE c.tenant_id=seller AND c.warehouse_id=warehouse AND e.id::text=current_setting('app.job_id',true)
  AND e.tenant_id=c.tenant_id AND e.warehouse_id=c.warehouse_id AND e.owner_scope='TENANT'
  AND e.type='inbound.cartons_confirmed' AND e.aggregate_type='receipt_cartons' AND e.aggregate_id=c.id
  AND e.schema_version=1 AND e.payload=jsonb_build_object('confirmationId',c.id));
$$;
REVOKE ALL ON FUNCTION orca_receipt_billing_scope(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_receipt_billing_scope(uuid,uuid) TO PUBLIC;

ALTER TABLE receipt_carton_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipt_carton_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY carton_read ON receipt_carton_confirmations FOR SELECT USING(orca_asn_review_allowed(warehouse_id,'read') OR orca_asn_review_allowed(warehouse_id,'create') OR orca_receipt_billing_scope(tenant_id,warehouse_id));
CREATE POLICY carton_read_guard ON receipt_carton_confirmations AS RESTRICTIVE FOR SELECT USING(orca_asn_review_allowed(warehouse_id,'read') OR orca_asn_review_allowed(warehouse_id,'create') OR orca_receipt_billing_scope(tenant_id,warehouse_id));
CREATE POLICY carton_create ON receipt_carton_confirmations FOR INSERT WITH CHECK(orca_asn_review_allowed(warehouse_id,'create'));
CREATE POLICY carton_create_guard ON receipt_carton_confirmations AS RESTRICTIVE FOR INSERT WITH CHECK(orca_asn_review_allowed(warehouse_id,'create'));
CREATE POLICY carton_update_guard ON receipt_carton_confirmations AS RESTRICTIVE FOR UPDATE USING(false);
CREATE POLICY carton_delete_guard ON receipt_carton_confirmations AS RESTRICTIVE FOR DELETE USING(false);

CREATE FUNCTION orca_carton_source_event_allowed(event_id uuid,event_type text,aggregate_type text,aggregate uuid,seller uuid,warehouse uuid,owner text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT event_type='inbound.cartons_confirmed' AND aggregate_type='receipt_cartons' AND owner='TENANT'
 AND public.orca_asn_review_allowed(warehouse,'create')
 AND EXISTS(SELECT 1 FROM public.receipt_carton_confirmations c WHERE c.id=aggregate AND c.source_event_id=event_id
  AND c.tenant_id=seller AND c.warehouse_id=warehouse AND c.xmin=pg_current_xact_id()::text::xid);
$$;
REVOKE ALL ON FUNCTION orca_carton_source_event_allowed(uuid,text,text,uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_carton_source_event_allowed(uuid,text,text,uuid,uuid,uuid,text) TO PUBLIC;

CREATE FUNCTION orca_carton_worker_event_allowed(event_id uuid,event_type text,aggregate_type text,aggregate uuid,seller uuid,warehouse uuid,owner text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='receipt_billing'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND nullif(current_setting('app.warehouse',true),'') IS NULL AND owner='TENANT'
 AND EXISTS(SELECT 1 FROM public.receipt_carton_confirmations c WHERE c.tenant_id=seller AND c.warehouse_id=warehouse
  AND ((event_type='inbound.cartons_confirmed' AND aggregate_type='receipt_cartons' AND aggregate=c.id AND event_id=c.source_event_id
    AND (current_setting('app.orca_action',true)='outbox.read' OR (event_id::text=current_setting('app.job_id',true) AND public.orca_receipt_billing_scope(seller,warehouse))))
   OR (event_type='billing.service_requested' AND aggregate_type='service_usage' AND aggregate=c.id AND public.orca_receipt_billing_scope(seller,warehouse))));
$$;
REVOKE ALL ON FUNCTION orca_carton_worker_event_allowed(uuid,text,text,uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_carton_worker_event_allowed(uuid,text,text,uuid,uuid,uuid,text) TO PUBLIC;

ALTER FUNCTION orca_resource_allowed(text,uuid,uuid,text) RENAME TO orca_resource_allowed_before_ss1073_cartons;
CREATE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.system_job',true)='receipt_billing' THEN
  RETURN session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM' AND resource='outbox'
   AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
   AND nullif(current_setting('app.warehouse',true),'') IS NULL
   AND ((current_setting('app.orca_action',true)='outbox.read' AND operation='read')
    OR (current_setting('app.orca_action',true)='outbox.update' AND operation IN ('read','create','update') AND public.orca_receipt_billing_scope(seller,warehouse)));
 END IF;
 RETURN public.orca_resource_allowed_before_ss1073_cartons(resource,seller,warehouse,operation);
END $$;
DO $$ DECLARE p record; q text; c text; BEGIN
 FOR p IN SELECT t.relname,pol.polname,pg_get_expr(pol.polqual,pol.polrelid) q,pg_get_expr(pol.polwithcheck,pol.polrelid) c
  FROM pg_policy pol JOIN pg_class t ON t.oid=pol.polrelid WHERE t.relnamespace='public'::regnamespace LOOP
  q=replace(p.q,'orca_resource_allowed_before_ss1073_cartons(','orca_resource_allowed(');
  c=replace(p.c,'orca_resource_allowed_before_ss1073_cartons(','orca_resource_allowed(');
  IF p.q IS DISTINCT FROM q THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,p.relname,q); END IF;
  IF p.c IS DISTINCT FROM c THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,p.relname,c); END IF;
 END LOOP;
END $$;

CREATE POLICY receipt_billing_outbox ON outbox_events FOR ALL
 USING(orca_carton_worker_event_allowed(id,type,aggregate_type,aggregate_id,tenant_id,warehouse_id,owner_scope::text))
 WITH CHECK(orca_carton_worker_event_allowed(id,type,aggregate_type,aggregate_id,tenant_id,warehouse_id,owner_scope::text));
-- The producer may acknowledge its physical event, never a financial consumer's intent.
CREATE POLICY carton_worker_update_guard ON outbox_events AS RESTRICTIVE FOR UPDATE
 USING(current_setting('app.system_job',true) IS DISTINCT FROM 'receipt_billing' OR type='inbound.cartons_confirmed')
 WITH CHECK(current_setting('app.system_job',true) IS DISTINCT FROM 'receipt_billing' OR type='inbound.cartons_confirmed');
CREATE POLICY carton_worker_delete_guard ON outbox_events AS RESTRICTIVE FOR DELETE
 USING(current_setting('app.system_job',true) IS DISTINCT FROM 'receipt_billing');
DO $$ DECLARE p record; worker text:='public.orca_carton_worker_event_allowed(id,type,aggregate_type,aggregate_id,tenant_id,warehouse_id,owner_scope::text)';
 producer text:='public.orca_carton_source_event_allowed(id,type,aggregate_type,aggregate_id,tenant_id,warehouse_id,owner_scope::text)'; BEGIN
 FOR p IN SELECT polname,polcmd,polpermissive,pg_get_expr(polqual,polrelid) q,pg_get_expr(polwithcheck,polrelid) c
  FROM pg_policy WHERE polrelid='outbox_events'::regclass AND polname NOT IN ('receipt_billing_outbox','carton_worker_update_guard','carton_worker_delete_guard') LOOP
  IF NOT p.polpermissive AND p.q IS NOT NULL THEN
   EXECUTE format('ALTER POLICY %I ON outbox_events USING (CASE WHEN current_setting(''app.system_job'',true)=''receipt_billing'' THEN (%s) ELSE (%s) END)',p.polname,worker,p.q);
  END IF;
  IF p.c IS NOT NULL THEN
   EXECUTE format('ALTER POLICY %I ON outbox_events WITH CHECK (CASE WHEN current_setting(''app.system_job'',true)=''receipt_billing'' THEN (%s) ELSE ((%s) OR (%s)) END)',p.polname,worker,p.c,producer);
  END IF;
 END LOOP;
END $$;

CREATE FUNCTION orca_carton_event_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.receipt_carton_confirmations;
BEGIN
 IF NEW.type='inbound.cartons_confirmed' THEN
  SELECT * INTO c FROM public.receipt_carton_confirmations WHERE id=NEW.aggregate_id;
  IF NOT coalesce(public.orca_carton_source_event_allowed(NEW.id,NEW.type,NEW.aggregate_type,NEW.aggregate_id,NEW.tenant_id,NEW.warehouse_id,NEW.owner_scope::text),false)
   OR NEW.schema_version<>1 OR NEW.payload IS DISTINCT FROM jsonb_build_object('confirmationId',c.id) OR NEW.status<>'PENDING' THEN
   RAISE EXCEPTION 'Carton event requires its immutable physical source' USING ERRCODE='42501'; END IF;
 END IF;
 IF NEW.type='billing.service_requested' AND (NEW.payload->>'refType'='RECEIPT_CARTONS' OR current_setting('app.system_job',true)='receipt_billing') THEN
  SELECT * INTO c FROM public.receipt_carton_confirmations WHERE id=NEW.aggregate_id;
  IF c.id IS NULL OR c.actual_carton_count<=0 OR NOT coalesce(public.orca_receipt_billing_scope(c.tenant_id,c.warehouse_id),false)
   OR NEW.tenant_id IS DISTINCT FROM c.tenant_id OR NEW.warehouse_id IS DISTINCT FROM c.warehouse_id
   OR NEW.owner_scope<>'TENANT' OR NEW.aggregate_type<>'service_usage' OR NEW.schema_version<>1
   OR NEW.status<>'PENDING' OR NEW.payload IS DISTINCT FROM c.billing_source THEN
   RAISE EXCEPTION 'Receipt billing requires exact confirmed physical evidence' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_carton_event_guard() FROM PUBLIC;
CREATE TRIGGER carton_event_guard BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION orca_carton_event_guard();

CREATE FUNCTION orca_carton_event_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.type='inbound.cartons_confirmed' AND (TG_OP='DELETE' OR
  (to_jsonb(NEW)-ARRAY['status','attempts','available_at','published_at','last_error','updated_at'])
   IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','attempts','available_at','published_at','last_error','updated_at'])) THEN
  RAISE EXCEPTION 'Carton source event is immutable' USING ERRCODE='42501'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER carton_event_immutable BEFORE UPDATE OR DELETE ON outbox_events FOR EACH ROW EXECUTE FUNCTION orca_carton_event_immutable();

CREATE FUNCTION orca_carton_ack_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.type='inbound.cartons_confirmed' AND NEW.status='PUBLISHED' AND EXISTS(
  SELECT 1 FROM public.receipt_carton_confirmations c WHERE c.source_event_id=NEW.id AND c.actual_carton_count>0
  AND NOT EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.tenant_id=c.tenant_id AND e.warehouse_id=c.warehouse_id
   AND e.aggregate_type='service_usage' AND e.aggregate_id=c.id AND e.type='billing.service_requested'
   AND e.owner_scope='TENANT' AND e.schema_version=1 AND e.payload=c.billing_source)) THEN
  RAISE EXCEPTION 'Physical event acknowledgement requires its durable billing intent' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION orca_carton_ack_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER carton_ack_guard AFTER UPDATE ON outbox_events
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_carton_ack_guard();

CREATE FUNCTION orca_carton_commit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.id=NEW.source_event_id AND e.tenant_id=NEW.tenant_id AND e.warehouse_id=NEW.warehouse_id
  AND e.aggregate_id=NEW.id AND e.aggregate_type='receipt_cartons' AND e.type='inbound.cartons_confirmed' AND e.owner_scope='TENANT'
  AND e.schema_version=1 AND e.status='PENDING' AND e.payload=jsonb_build_object('confirmationId',NEW.id)) THEN
  RAISE EXCEPTION 'Carton confirmation and its recovery event must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION orca_carton_commit_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER carton_commit_guard AFTER INSERT ON receipt_carton_confirmations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_carton_commit_guard();

GRANT SELECT ON receipt_carton_confirmations TO orca_worker_app;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
 GRANT SELECT,INSERT ON receipt_carton_confirmations TO app_user;
END IF; END $$;
COMMIT;
