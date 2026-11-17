BEGIN;
SET LOCAL lock_timeout = '3s';

-- UC-164 (optional AI): one persistent run per seller/SKU/region/business day.
-- A retry re-queues the same row under a new job id, so quota counts SKU/region combinations
-- while attempts bounds provider spend per combination.
CREATE TABLE demand_forecast_runs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  product_id uuid NOT NULL,
  region text NOT NULL CHECK (region IN ('NORTH','CENTRAL','SOUTH')),
  forecast_start_date date NOT NULL,
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','RUNNING','PREDICTED','DISABLED','INSUFFICIENT_DATA','PROVIDER_UNAVAILABLE','FAILED')),
  attempts smallint NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 3),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,product_id) REFERENCES products(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT demand_forecast_runs_daily_key UNIQUE (tenant_id,product_id,region,forecast_start_date)
);
CREATE INDEX demand_forecast_runs_tenant_created_idx ON demand_forecast_runs(tenant_id,created_at DESC,id);

-- State machine guard for every principal, including table owners that bypass RLS.
CREATE FUNCTION orca_demand_forecast_run_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.product_id IS DISTINCT FROM OLD.product_id
  OR NEW.region IS DISTINCT FROM OLD.region OR NEW.forecast_start_date IS DISTINCT FROM OLD.forecast_start_date
  OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
  RAISE EXCEPTION 'demand forecast run identity is immutable' USING ERRCODE='check_violation';
 END IF;
 IF OLD.status='QUEUED' AND NEW.status='RUNNING' AND NEW.id=OLD.id AND NEW.attempts=OLD.attempts AND NEW.result IS NULL THEN
  RETURN NEW;
 END IF;
 IF OLD.status='RUNNING' AND NEW.status IN ('PREDICTED','DISABLED','INSUFFICIENT_DATA','PROVIDER_UNAVAILABLE','FAILED')
  AND NEW.id=OLD.id AND NEW.attempts=OLD.attempts THEN
  RETURN NEW;
 END IF;
 IF NEW.status='QUEUED' AND NEW.id<>OLD.id AND NEW.attempts=OLD.attempts+1 AND NEW.result IS NULL
  AND (OLD.status IN ('FAILED','PROVIDER_UNAVAILABLE')
   OR (OLD.status='RUNNING' AND OLD.updated_at < now()-interval '10 minutes')) THEN
  RETURN NEW;
 END IF;
 RAISE EXCEPTION 'invalid demand forecast run transition % -> %', OLD.status, NEW.status USING ERRCODE='check_violation';
END $$;
CREATE TRIGGER demand_forecast_runs_transition BEFORE UPDATE ON demand_forecast_runs
 FOR EACH ROW EXECUTE FUNCTION orca_demand_forecast_run_transition();

CREATE FUNCTION orca_forecast_run_owner(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='TENANT'
 AND current_setting('app.orca_action',true)='inventory.read'
 AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND orca_has_seller_role(ARRAY['SELLER_OWNER'])
 AND EXISTS(SELECT 1 FROM tenants WHERE id=seller AND status='ACTIVE' AND deleted_at IS NULL)
$$;
CREATE FUNCTION orca_forecast_run_worker(seller uuid, run_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app'
 AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='demand_forecast'
 AND current_setting('app.orca_action',true)='inventory.read'
 AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND run_id::text=current_setting('app.job_id',true)
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
$$;
REVOKE ALL ON FUNCTION orca_forecast_run_owner(uuid),orca_forecast_run_worker(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_forecast_run_owner(uuid),orca_forecast_run_worker(uuid,uuid) TO app_user,orca_worker_app;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
  GRANT EXECUTE ON FUNCTION orca_forecast_run_owner(uuid),orca_forecast_run_worker(uuid,uuid) TO orca_app;
  GRANT SELECT,INSERT ON demand_forecast_runs TO orca_app;
  GRANT UPDATE(id,status,attempts,result,updated_at) ON demand_forecast_runs TO orca_app;
 END IF;
END $$;
ALTER TABLE demand_forecast_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE demand_forecast_runs FORCE ROW LEVEL SECURITY;
-- Bootstrap recognizes this restrictive guard and must not restore tenant-only access.
CREATE POLICY orca_read_guard ON demand_forecast_runs AS RESTRICTIVE FOR ALL
 USING (orca_forecast_run_owner(tenant_id) OR orca_forecast_run_worker(tenant_id,id))
 WITH CHECK (orca_forecast_run_owner(tenant_id) OR orca_forecast_run_worker(tenant_id,id));
CREATE POLICY forecast_owner_read ON demand_forecast_runs FOR SELECT USING (orca_forecast_run_owner(tenant_id));
CREATE POLICY forecast_owner_insert ON demand_forecast_runs FOR INSERT
 WITH CHECK (orca_forecast_run_owner(tenant_id) AND status='QUEUED' AND attempts=1 AND result IS NULL);
-- Owners may only re-queue a failed, provider-unavailable or abandoned (stale RUNNING) run.
CREATE POLICY forecast_owner_retry ON demand_forecast_runs FOR UPDATE
 USING (orca_forecast_run_owner(tenant_id) AND (status IN ('FAILED','PROVIDER_UNAVAILABLE')
  OR (status='RUNNING' AND updated_at < now()-interval '10 minutes')))
 WITH CHECK (orca_forecast_run_owner(tenant_id) AND status='QUEUED' AND result IS NULL);
CREATE POLICY forecast_worker_read ON demand_forecast_runs FOR SELECT TO orca_worker_app USING (orca_forecast_run_worker(tenant_id,id));
CREATE POLICY forecast_worker_update ON demand_forecast_runs FOR UPDATE TO orca_worker_app USING (orca_forecast_run_worker(tenant_id,id)) WITH CHECK (orca_forecast_run_worker(tenant_id,id));
GRANT SELECT,INSERT ON demand_forecast_runs TO app_user;
GRANT SELECT ON demand_forecast_runs TO orca_worker_app;
GRANT UPDATE(id,status,attempts,result,updated_at) ON demand_forecast_runs TO app_user;
GRANT UPDATE(status,result,updated_at) ON demand_forecast_runs TO orca_worker_app;
COMMIT;
