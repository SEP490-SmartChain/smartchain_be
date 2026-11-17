BEGIN;
SET LOCAL lock_timeout = '5s';

-- The job guard runs as the invoking role under the carrier_purchase action, so row-level
-- security on carrier_accounts (resource "carrier") hid the account and every sandbox
-- collection job was rejected. Expose only the boolean the guard needs.
CREATE FUNCTION orca_rate_collection_account_is_connected_sandbox(p_account_id uuid, p_carrier_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.carrier_accounts a
    WHERE a.id=p_account_id AND a.carrier_id=p_carrier_id
      AND a.environment='SANDBOX' AND a.status='CONNECTED'
  )
$$;
REVOKE ALL ON FUNCTION orca_rate_collection_account_is_connected_sandbox(uuid,uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
    GRANT EXECUTE ON FUNCTION orca_rate_collection_account_is_connected_sandbox(uuid,uuid) TO orca_app;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
    GRANT EXECUTE ON FUNCTION orca_rate_collection_account_is_connected_sandbox(uuid,uuid) TO app_user;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_worker_app') THEN
    GRANT EXECUTE ON FUNCTION orca_rate_collection_account_is_connected_sandbox(uuid,uuid) TO orca_worker_app;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION orca_rate_collection_job_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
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
    IF NOT public.orca_rate_collection_account_is_connected_sandbox(NEW.carrier_account_id, NEW.carrier_id) THEN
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

COMMIT;
