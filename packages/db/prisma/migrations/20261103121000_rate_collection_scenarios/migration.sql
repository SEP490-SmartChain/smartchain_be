BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE rate_collection_jobs
  ADD COLUMN carrier_account_id uuid REFERENCES carrier_accounts(id) ON DELETE RESTRICT;
DROP TRIGGER IF EXISTS rate_collection_job_insert_guard ON rate_collection_jobs;
DROP FUNCTION IF EXISTS orca_rate_collection_job_insert_guard();
CREATE INDEX rate_collection_jobs_account_time_idx
  ON rate_collection_jobs(carrier_account_id, started_at DESC);

CREATE TABLE rate_collection_scenarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  carrier_id uuid NOT NULL REFERENCES carriers(id) ON DELETE RESTRICT,
  service_id uuid NOT NULL,
  name varchar(120) NOT NULL CHECK (length(trim(name)) BETWEEN 3 AND 120),
  origin_zone varchar(80) NOT NULL,
  dest_zone varchar(80) NOT NULL,
  receiver_area "RateReceiverArea" NOT NULL,
  origin_division_code varchar(32) NOT NULL,
  destination_division_code varchar(32) NOT NULL,
  weight_g integer NOT NULL CHECK (weight_g BETWEEN 1 AND 2000000),
  length_cm integer NOT NULL CHECK (length_cm BETWEEN 1 AND 500),
  width_cm integer NOT NULL CHECK (width_cm BETWEEN 1 AND 500),
  height_cm integer NOT NULL CHECK (height_cm BETWEEN 1 AND 500),
  declared_value_vnd numeric(14,2) NOT NULL DEFAULT 0 CHECK (declared_value_vnd >= 0),
  cod_value_vnd numeric(14,2) NOT NULL DEFAULT 0 CHECK (cod_value_vnd >= 0),
  is_active boolean NOT NULL DEFAULT true,
  is_sample boolean NOT NULL DEFAULT true,
  created_by_platform_user_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_collection_scenario_service_fk FOREIGN KEY(carrier_id,service_id)
    REFERENCES carrier_services(carrier_id,id) ON DELETE RESTRICT,
  CONSTRAINT rate_collection_scenarios_unique_name UNIQUE(carrier_id,service_id,name)
);
CREATE INDEX rate_collection_scenarios_active_idx
  ON rate_collection_scenarios(carrier_id,is_active,origin_zone,dest_zone);

CREATE TABLE rate_quote_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_job_id uuid NOT NULL REFERENCES rate_collection_jobs(id) ON DELETE RESTRICT,
  scenario_id uuid NOT NULL REFERENCES rate_collection_scenarios(id) ON DELETE RESTRICT,
  carrier_id uuid NOT NULL REFERENCES carriers(id) ON DELETE RESTRICT,
  service_id uuid NOT NULL,
  quoted_price_vnd numeric(14,2) CHECK (quoted_price_vnd IS NULL OR quoted_price_vnd >= 0),
  delivery_days numeric(6,2) CHECK (delivery_days IS NULL OR delivery_days >= 0),
  fee_breakdown jsonb NOT NULL CHECK (jsonb_typeof(fee_breakdown)='object'),
  is_deliverable boolean NOT NULL,
  error_code varchar(100),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  is_sample boolean NOT NULL DEFAULT true,
  CONSTRAINT rate_quote_observation_service_fk FOREIGN KEY(carrier_id,service_id)
    REFERENCES carrier_services(carrier_id,id) ON DELETE RESTRICT,
  CONSTRAINT rate_quote_observation_job_scenario_unique UNIQUE(collection_job_id,scenario_id)
);
CREATE INDEX rate_quote_observations_scenario_time_idx
  ON rate_quote_observations(scenario_id,recorded_at DESC);

ALTER TABLE rate_collection_scenarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_collection_scenarios FORCE ROW LEVEL SECURITY;
CREATE POLICY rate_collection_scenarios_read ON rate_collection_scenarios FOR SELECT
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_collection_scenarios_create ON rate_collection_scenarios FOR INSERT
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));
CREATE POLICY rate_collection_scenarios_update ON rate_collection_scenarios FOR UPDATE
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));
CREATE POLICY rate_collection_scenarios_read_guard ON rate_collection_scenarios AS RESTRICTIVE FOR SELECT
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_collection_scenarios_create_guard ON rate_collection_scenarios AS RESTRICTIVE FOR INSERT
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));
CREATE POLICY rate_collection_scenarios_update_guard ON rate_collection_scenarios AS RESTRICTIVE FOR UPDATE
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));

ALTER TABLE rate_quote_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_quote_observations FORCE ROW LEVEL SECURITY;
CREATE POLICY rate_quote_observations_read ON rate_quote_observations FOR SELECT
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_quote_observations_create ON rate_quote_observations FOR INSERT
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));
CREATE POLICY rate_quote_observations_read_guard ON rate_quote_observations AS RESTRICTIVE FOR SELECT
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_quote_observations_create_guard ON rate_quote_observations AS RESTRICTIVE FOR INSERT
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));

CREATE FUNCTION orca_rate_collection_job_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE account carrier_accounts%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Rate collection jobs cannot be deleted' USING ERRCODE='42501'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.source='CONTRACT_IMPORT' THEN
      IF current_setting('app.actor_scope',true)<>'PLATFORM'
        OR current_setting('app.orca_action',true)<>'carrier_purchase.create'
        OR NEW.created_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
        OR NEW.environment IS NOT NULL OR NEW.triggered_by<>'MANUAL'
        OR NEW.status<>'SUCCEEDED' OR NEW.finished_at IS NULL
        OR NEW.idempotency_key IS NULL OR NEW.record_count<1 OR NEW.carrier_account_id IS NOT NULL THEN
        RAISE EXCEPTION 'Contract import actor and completed evidence required' USING ERRCODE='42501';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.source<>'SANDBOX_API' OR NEW.environment<>'SANDBOX'
      OR NEW.status<>'PENDING' OR NEW.record_count<>0 OR NEW.finished_at IS NOT NULL
      OR NEW.carrier_account_id IS NULL OR NEW.content_hash !~ '^[a-f0-9]{64}$' THEN
      RAISE EXCEPTION 'Invalid sandbox rate collection job' USING ERRCODE='42501';
    END IF;
    SELECT * INTO account FROM carrier_accounts WHERE id=NEW.carrier_account_id;
    IF account.id IS NULL OR account.carrier_id<>NEW.carrier_id
      OR account.environment<>'SANDBOX' OR account.status<>'CONNECTED' THEN
      RAISE EXCEPTION 'A connected SANDBOX carrier account is required' USING ERRCODE='42501';
    END IF;
    IF current_setting('app.actor_scope',true)='PLATFORM' THEN
      IF current_setting('app.orca_action',true)<>'carrier_purchase.create'
        OR NEW.triggered_by<>'MANUAL'
        OR NEW.created_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
        OR NEW.idempotency_key IS NULL THEN
        RAISE EXCEPTION 'Manual collection actor is required' USING ERRCODE='42501';
      END IF;
    ELSIF current_setting('app.actor_scope',true)='SYSTEM'
      AND current_setting('app.system_job',true)='rate_collection' THEN
      IF NEW.triggered_by<>'SCHEDULE' OR NEW.created_by_platform_user_id IS NOT NULL THEN
        RAISE EXCEPTION 'Scheduled collection actor is invalid' USING ERRCODE='42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Rate collection requires platform or scheduled worker context' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.source='CONTRACT_IMPORT'
    OR current_setting('app.actor_scope',true)<>'SYSTEM'
    OR current_setting('app.system_job',true)<>'rate_collection'
    OR current_setting('app.orca_action',true)<>'carrier_purchase.update'
    OR NEW.id<>OLD.id OR NEW.carrier_id<>OLD.carrier_id OR NEW.source<>OLD.source
    OR NEW.environment IS DISTINCT FROM OLD.environment
    OR NEW.triggered_by<>OLD.triggered_by OR NEW.is_sample<>OLD.is_sample
    OR NEW.created_by_platform_user_id IS DISTINCT FROM OLD.created_by_platform_user_id
    OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.content_hash<>OLD.content_hash OR NEW.carrier_account_id IS DISTINCT FROM OLD.carrier_account_id
    OR NOT ((OLD.status='PENDING' AND NEW.status='RUNNING' AND NEW.finished_at IS NULL)
      OR (OLD.status='RUNNING' AND NEW.status IN ('SUCCEEDED','PARTIAL','FAILED') AND NEW.finished_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'Invalid immutable rate collection job transition' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rate_collection_job_guard BEFORE INSERT OR UPDATE OR DELETE ON rate_collection_jobs
  FOR EACH ROW EXECUTE FUNCTION orca_rate_collection_job_guard();

CREATE FUNCTION orca_rate_collection_scenario_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Rate scenarios must be deactivated, not deleted' USING ERRCODE='42501'; END IF;
  IF TG_OP='INSERT' THEN
    IF current_setting('app.actor_scope',true)<>'PLATFORM'
      OR current_setting('app.orca_action',true)<>'carrier_purchase.create'
      OR NEW.created_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid THEN
      RAISE EXCEPTION 'Platform actor required for rate scenario configuration' USING ERRCODE='42501';
    END IF;
  ELSE
    IF current_setting('app.actor_scope',true)<>'PLATFORM'
      OR current_setting('app.orca_action',true)<>'carrier_purchase.update'
      OR NEW.id<>OLD.id OR NEW.carrier_id<>OLD.carrier_id OR NEW.service_id<>OLD.service_id
      OR NEW.created_by_platform_user_id<>OLD.created_by_platform_user_id
      OR NEW.is_sample<>OLD.is_sample THEN
      RAISE EXCEPTION 'Rate scenario identity and provenance are immutable' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rate_collection_scenario_guard BEFORE INSERT OR UPDATE OR DELETE ON rate_collection_scenarios
  FOR EACH ROW EXECUTE FUNCTION orca_rate_collection_scenario_guard();

CREATE FUNCTION orca_rate_quote_observation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE j rate_collection_jobs%ROWTYPE; s rate_collection_scenarios%ROWTYPE;
BEGIN
  IF TG_OP<>'INSERT' OR current_setting('app.actor_scope',true)<>'SYSTEM'
    OR current_setting('app.system_job',true)<>'rate_collection'
    OR current_setting('app.orca_action',true)<>'carrier_purchase.create' THEN
    RAISE EXCEPTION 'Quote observations are append-only worker evidence' USING ERRCODE='42501';
  END IF;
  SELECT * INTO j FROM rate_collection_jobs WHERE id=NEW.collection_job_id;
  SELECT * INTO s FROM rate_collection_scenarios WHERE id=NEW.scenario_id;
  IF j.id IS NULL OR j.status<>'RUNNING' OR j.source<>'SANDBOX_API'
    OR j.environment<>'SANDBOX' OR j.carrier_id<>NEW.carrier_id
    OR s.id IS NULL OR NOT s.is_active OR s.carrier_id<>NEW.carrier_id
    OR s.service_id<>NEW.service_id OR s.is_sample<>NEW.is_sample THEN
    RAISE EXCEPTION 'Quote observation must match active sandbox job and scenario' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rate_quote_observation_guard BEFORE INSERT OR UPDATE OR DELETE ON rate_quote_observations
  FOR EACH ROW EXECUTE FUNCTION orca_rate_quote_observation_guard();

DO $$ DECLARE definition text; BEGIN
  definition:=pg_get_functiondef('public.orca_system_job_allowed(text,text,text)'::regprocedure);
  definition:=replace(definition,'CREATE OR REPLACE FUNCTION public.orca_system_job_allowed(','CREATE FUNCTION public.orca_system_job_allowed_before_rate_collection(');
  EXECUTE definition;
END $$;
CREATE OR REPLACE FUNCTION orca_system_job_allowed(job text,resource text,operation text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT (job='rate_collection' AND (
      (resource='carrier_purchase' AND operation IN ('read','create','update'))
      OR (resource='carrier' AND operation='read')
      OR (resource='warehouse' AND operation='read')
      OR (resource='orders' AND operation='read')
      OR (resource='execution' AND operation='read')
    )) OR public.orca_system_job_allowed_before_rate_collection(job,resource,operation);
$$;

GRANT SELECT,INSERT,UPDATE ON rate_collection_jobs,rate_collection_scenarios,rate_quote_observations TO orca_worker_app;
CREATE POLICY rate_collection_job_update ON rate_collection_jobs FOR UPDATE
  USING (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));
CREATE POLICY rate_collection_scenario_update ON rate_collection_scenarios FOR UPDATE
  USING (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));
CREATE POLICY rate_collection_job_system_update ON rate_collection_jobs AS RESTRICTIVE FOR UPDATE
  USING (current_setting('app.actor_scope',true)='PLATFORM' OR public.orca_system_job_allowed('rate_collection','carrier_purchase','update'))
  WITH CHECK (current_setting('app.actor_scope',true)='PLATFORM' OR public.orca_system_job_allowed('rate_collection','carrier_purchase','update'));
CREATE POLICY rate_collection_scenario_system_update ON rate_collection_scenarios AS RESTRICTIVE FOR UPDATE
  USING (current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK (current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));
GRANT SELECT (id,carrier_id,warehouse_id,environment,encrypted_credentials,pickup_mapping,status,key_version) ON carrier_accounts TO orca_worker_app;
GRANT SELECT ON admin_divisions,carrier_location_mappings,carrier_services TO orca_worker_app;
GRANT SELECT ON warehouses,orders,fulfillment_orders,carrier_rate_cards,carrier_zones TO orca_worker_app;

COMMIT;
