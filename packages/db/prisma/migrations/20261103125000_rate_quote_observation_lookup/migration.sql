BEGIN;
SET LOCAL lock_timeout = '5s';

-- The observation guard runs as the invoking worker under carrier_purchase.create, a context in which
-- row-level security hides the job and scenario it must verify, so every insert was rejected.
-- Expose only the boolean match the guard needs.
CREATE FUNCTION orca_rate_quote_observation_matches(
  p_job_id uuid, p_scenario_id uuid, p_carrier_id uuid, p_service_id uuid, p_is_sample boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.rate_collection_jobs j, public.rate_collection_scenarios s
    WHERE j.id=p_job_id AND s.id=p_scenario_id
      AND j.status='RUNNING' AND j.source='SANDBOX_API' AND j.environment='SANDBOX'
      AND j.carrier_id=p_carrier_id
      AND s.is_active AND s.carrier_id=p_carrier_id
      AND s.service_id=p_service_id AND s.is_sample=p_is_sample
  )
$$;
REVOKE ALL ON FUNCTION orca_rate_quote_observation_matches(uuid,uuid,uuid,uuid,boolean) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
    GRANT EXECUTE ON FUNCTION orca_rate_quote_observation_matches(uuid,uuid,uuid,uuid,boolean) TO orca_app;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
    GRANT EXECUTE ON FUNCTION orca_rate_quote_observation_matches(uuid,uuid,uuid,uuid,boolean) TO app_user;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_worker_app') THEN
    GRANT EXECUTE ON FUNCTION orca_rate_quote_observation_matches(uuid,uuid,uuid,uuid,boolean) TO orca_worker_app;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION orca_rate_quote_observation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP<>'INSERT' OR current_setting('app.actor_scope',true)<>'SYSTEM'
    OR current_setting('app.system_job',true)<>'rate_collection'
    OR current_setting('app.orca_action',true)<>'carrier_purchase.create' THEN
    RAISE EXCEPTION 'Quote observations are append-only worker evidence' USING ERRCODE='42501';
  END IF;
  IF NOT public.orca_rate_quote_observation_matches(
    NEW.collection_job_id, NEW.scenario_id, NEW.carrier_id, NEW.service_id, NEW.is_sample) THEN
    RAISE EXCEPTION 'Quote observation must match active sandbox job and scenario' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
