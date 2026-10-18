-- SS-999: additive service metering; never backfill charges from legacy usage.
CREATE TABLE service_usage_meters (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 period_key text NOT NULL,
 fee_type text NOT NULL,
 quantity numeric(20,6) NOT NULL CHECK(quantity>=0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,period_key,fee_type)
);
ALTER TABLE service_usage_meters ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_usage_meters FORCE ROW LEVEL SECURITY;

-- A changed reference label must not mint a second charge for the same fee/ref ID.
CREATE UNIQUE INDEX service_billable_canonical_key
 ON billable_events(tenant_id,fee_type,ref_id,component_key)
 WHERE component_key IN ('service-included-v1','service-charge-v1');

-- Binding a worker principal to a committed outbox record is not a caller-provided seller grant.
CREATE FUNCTION orca_service_billing_scope(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app'
 AND current_setting('app.actor_scope',true)='SYSTEM'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND current_setting('app.system_job',true)='service_billing'
 AND current_setting('app.orca_action',true)='finance.create'
 AND seller::text=current_setting('app.current_tenant',true)
 AND EXISTS(SELECT 1 FROM public.outbox_events e
   WHERE e.id::text=current_setting('app.job_id',true)
   AND e.tenant_id=seller AND e.owner_scope='TENANT'
   AND e.type='billing.service_requested' AND e.aggregate_type='service_usage'
   AND e.schema_version=1 AND e.payload->>'tenantId'=seller::text
   AND e.payload->>'refId'=e.aggregate_id::text)
$$;
REVOKE ALL ON FUNCTION orca_service_billing_scope(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_service_billing_scope(uuid) TO PUBLIC;

-- Preserve the complete existing authorization implementation.
ALTER FUNCTION orca_resource_allowed(text,uuid,uuid,text) RENAME TO orca_resource_allowed_before_ss999;
CREATE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
-- Preserves orca_commercial_worker_scope and previous gates via orca_resource_allowed_before_ss999.
DECLARE action text:=current_setting('app.orca_action',true);
BEGIN
 IF resource='service_tariff' AND current_setting('app.system_job',true) IS DISTINCT FROM 'service_billing' THEN
  IF action NOT IN ('service_tariff.read','service_tariff.create','service_tariff.update') THEN
   RETURN public.orca_resource_allowed_before_ss999('tariff',seller,warehouse,operation);
  END IF;
  RETURN current_setting('app.actor_scope',true)='PLATFORM'
    AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN','ORCA_ACCOUNTANT'])
    AND (operation='read' OR (operation='create' AND action IN ('service_tariff.create','service_tariff.update'))
      OR (operation IN ('update','delete') AND action='service_tariff.update'));
 END IF;
 IF resource='outbox' AND operation='create' AND action IN ('service_tariff.create','service_tariff.update') THEN
  RETURN current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN','ORCA_ACCOUNTANT']);
 END IF;
 IF current_setting('app.system_job',true)='service_billing_outbox' THEN
  RETURN session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
   AND resource='outbox' AND ((action='outbox.read' AND operation='read') OR
     (action='outbox.update' AND operation IN ('read','update') AND nullif(current_setting('app.job_id',true),'') IS NOT NULL));
 END IF;
 IF current_setting('app.system_job',true)='service_billing' THEN
  IF NOT public.orca_service_billing_scope(nullif(current_setting('app.current_tenant',true),'')::uuid) THEN RETURN false; END IF;
  RETURN (seller IS NULL OR seller::text=current_setting('app.current_tenant',true))
    AND ((resource IN ('contract','tariff','service_tariff') AND operation='read')
      OR (resource='finance' AND operation IN ('read','create'))
      OR (resource='outbox' AND operation IN ('read','update')));
 END IF;
 RETURN public.orca_resource_allowed_before_ss999(resource,seller,warehouse,operation);
END $$;

-- Existing policies reference the function OID; replace their expression to use the wrapper.
DO $$ DECLARE p record; expression text; checked text; BEGIN
 FOR p IN SELECT c.relname,pol.polname,pol.polcmd,pg_get_expr(pol.polqual,pol.polrelid) q,
   pg_get_expr(pol.polwithcheck,pol.polrelid) c FROM pg_policy pol JOIN pg_class c ON c.oid=pol.polrelid
   WHERE c.relnamespace='public'::regnamespace LOOP
  expression:=replace(p.q,'orca_resource_allowed_before_ss999(','orca_resource_allowed(');
  checked:=replace(p.c,'orca_resource_allowed_before_ss999(','orca_resource_allowed(');
  IF p.relname IN ('service_tariff_versions','service_tariff_lines') THEN
   expression:=replace(expression,'''tariff''','''service_tariff''');
   checked:=replace(checked,'''tariff''','''service_tariff''');
  END IF;
  IF p.q IS DISTINCT FROM expression THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,p.relname,expression); END IF;
  IF p.c IS DISTINCT FROM checked THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,p.relname,checked); END IF;
 END LOOP;
END $$;

CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE service_tariff_versions ADD CONSTRAINT service_tariff_effective_no_overlap EXCLUDE USING gist
 (code WITH =,tstzrange(effective_from,effective_to,'[)') WITH &&) WHERE(status='PUBLISHED');
ALTER TABLE service_tariff_lines ADD CONSTRAINT service_tariff_band_no_overlap EXCLUDE USING gist
 (tariff_version_id WITH =,fee_type WITH =,unit WITH =,numrange(lower_bound,upper_bound,'[)') WITH &&);

CREATE POLICY service_meter_scope ON service_usage_meters FOR ALL
 USING(public.orca_service_billing_scope(tenant_id)) WITH CHECK(public.orca_service_billing_scope(tenant_id));
CREATE POLICY orca_read_guard ON service_usage_meters AS RESTRICTIVE FOR ALL
 USING(public.orca_service_billing_scope(tenant_id)) WITH CHECK(public.orca_service_billing_scope(tenant_id));
GRANT SELECT,INSERT,UPDATE ON service_usage_meters TO orca_worker_app;
GRANT SELECT ON service_plan_versions,service_tariff_versions,service_tariff_lines,seller_plan_changes TO orca_worker_app;
GRANT SELECT,INSERT ON billable_events,seller_ledger_entries TO orca_worker_app;

-- Source intent contents and business references are immutable; delivery metadata may advance.
CREATE FUNCTION orca_service_intent_admission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.type='billing.service_requested' AND NOT (
   (session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM') OR
   (coalesce(current_setting('app.actor_scope',true),'')='' AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolsuper))
 ) THEN
  RAISE EXCEPTION 'Service billing intent requires a scoped trusted producer' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER service_billing_intent_admission BEFORE INSERT ON outbox_events
 FOR EACH ROW EXECUTE FUNCTION orca_service_intent_admission();

CREATE FUNCTION orca_service_intent_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.type='billing.service_requested' AND (TG_OP='DELETE' OR
   (to_jsonb(NEW)-ARRAY['status','attempts','available_at','published_at','last_error','updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','attempts','available_at','published_at','last_error','updated_at'])) THEN
  RAISE EXCEPTION 'Service billing source evidence is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER service_billing_intent_immutable BEFORE UPDATE OR DELETE ON outbox_events
 FOR EACH ROW EXECUTE FUNCTION orca_service_intent_immutable();

-- The core outbox guard recognizes this dedicated discovery job, not a blanket SYSTEM grant.
CREATE POLICY service_billing_outbox ON outbox_events FOR ALL
 USING(session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='service_billing_outbox'
 AND (current_setting('app.orca_action',true)='outbox.read' OR (current_setting('app.orca_action',true)='outbox.update' AND id::text=current_setting('app.job_id',true)))
 AND type='billing.service_requested' AND aggregate_type='service_usage' AND owner_scope='TENANT' AND tenant_id IS NOT NULL);
-- Restrictive guards must permit only this exact discovery shape while retaining their old expressions.
DO $$ DECLARE p record; expr text; discovery text:=
 'session_user=''orca_worker_app'' AND current_setting(''app.actor_scope'',true)=''SYSTEM'' AND current_setting(''app.system_job'',true)=''service_billing_outbox'' AND (current_setting(''app.orca_action'',true)=''outbox.read'' OR (current_setting(''app.orca_action'',true)=''outbox.update'' AND id::text=current_setting(''app.job_id'',true))) AND type=''billing.service_requested'' AND aggregate_type=''service_usage'' AND owner_scope=''TENANT'' AND tenant_id IS NOT NULL';
BEGIN
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) q,pg_get_expr(polwithcheck,polrelid) c FROM pg_policy
   WHERE polrelid='outbox_events'::regclass AND polcmd IN ('r','w','*') AND NOT polpermissive LOOP
   expr:=format('CASE WHEN current_setting(''app.system_job'',true)=''service_billing_outbox'' THEN (%s) ELSE (%s) END',discovery,coalesce(p.q,'false'));
   EXECUTE format('ALTER POLICY %I ON outbox_events USING (%s)',p.polname,expr);
   IF p.c IS NOT NULL THEN
    expr:=format('CASE WHEN current_setting(''app.system_job'',true)=''service_billing_outbox'' THEN (%s) ELSE (%s) END',discovery,p.c);
    EXECUTE format('ALTER POLICY %I ON outbox_events WITH CHECK (%s)',p.polname,expr);
   END IF;
 END LOOP;
END $$;

CREATE FUNCTION orca_service_tariff_window_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.effective_to IS DISTINCT FROM OLD.effective_to AND NEW.effective_to IS NOT NULL
  AND EXISTS(SELECT 1 FROM public.billable_events WHERE service_tariff_version_id=NEW.id AND event_at>=NEW.effective_to) THEN
  RAISE EXCEPTION 'Tariff window cannot exclude recorded events' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_service_tariff_window_guard() FROM PUBLIC;
CREATE TRIGGER service_tariff_window_guard BEFORE UPDATE ON service_tariff_versions
 FOR EACH ROW EXECUTE FUNCTION orca_service_tariff_window_guard();
