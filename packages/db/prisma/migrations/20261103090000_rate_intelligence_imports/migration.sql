BEGIN;

CREATE TYPE "RateCollectionSource" AS ENUM ('SANDBOX_API', 'PRODUCTION_API', 'CONTRACT_IMPORT');
CREATE TYPE "RateCollectionStatus" AS ENUM ('SUCCEEDED', 'PARTIAL', 'FAILED');
CREATE TYPE "RateCollectionTrigger" AS ENUM ('MANUAL', 'SCHEDULE');
CREATE TYPE "RateReceiverArea" AS ENUM ('WARD', 'COMMUNE');
CREATE UNIQUE INDEX carrier_services_carrier_id_pair_key ON carrier_services(carrier_id,id);

CREATE TABLE rate_collection_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  carrier_id uuid NOT NULL REFERENCES carriers(id) ON DELETE RESTRICT,
  source "RateCollectionSource" NOT NULL,
  environment "DeploymentEnvironment",
  status "RateCollectionStatus" NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  record_count integer NOT NULL DEFAULT 0 CHECK (record_count BETWEEN 0 AND 500),
  error_code varchar(100),
  triggered_by "RateCollectionTrigger" NOT NULL,
  is_sample boolean NOT NULL DEFAULT false,
  created_by_platform_user_id uuid REFERENCES platform_users(id) ON DELETE RESTRICT,
  idempotency_key varchar(100),
  content_hash varchar(64) NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_collection_jobs_actor_key UNIQUE(created_by_platform_user_id,idempotency_key),
  CONSTRAINT rate_collection_jobs_import_shape CHECK (
    (source='CONTRACT_IMPORT' AND environment IS NULL AND triggered_by='MANUAL'
      AND status='SUCCEEDED' AND finished_at IS NOT NULL AND created_by_platform_user_id IS NOT NULL
      AND idempotency_key IS NOT NULL AND record_count > 0)
    OR (source<>'CONTRACT_IMPORT' AND environment IS NOT NULL)
  )
);
CREATE INDEX rate_collection_jobs_carrier_time_idx ON rate_collection_jobs(carrier_id,started_at DESC);

CREATE TABLE rate_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_job_id uuid NOT NULL REFERENCES rate_collection_jobs(id) ON DELETE RESTRICT,
  carrier_id uuid NOT NULL REFERENCES carriers(id) ON DELETE RESTRICT,
  service_id uuid NOT NULL,
  origin_zone varchar(80) NOT NULL,
  dest_zone varchar(80) NOT NULL,
  receiver_area "RateReceiverArea" NOT NULL,
  weight_min_g integer NOT NULL CHECK (weight_min_g BETWEEN 0 AND 2000000),
  weight_max_g integer NOT NULL CHECK (weight_max_g BETWEEN 1 AND 2000001),
  base_weight_g integer NOT NULL CHECK (base_weight_g BETWEEN 1 AND 2000000),
  base_price_vnd numeric(14,2) NOT NULL CHECK (base_price_vnd >= 0),
  step_weight_g integer NOT NULL CHECK (step_weight_g BETWEEN 1 AND 2000000),
  step_price_vnd numeric(14,2) NOT NULL CHECK (step_price_vnd >= 0),
  vat_included boolean NOT NULL DEFAULT false,
  effective_from timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  source "RateCollectionSource" NOT NULL,
  environment "DeploymentEnvironment",
  is_sample boolean NOT NULL DEFAULT false,
  CONSTRAINT rate_snapshots_weight_order CHECK (weight_min_g < weight_max_g),
  CONSTRAINT rate_snapshots_carrier_service_fk FOREIGN KEY(carrier_id,service_id) REFERENCES carrier_services(carrier_id,id) ON DELETE RESTRICT,
  CONSTRAINT rate_snapshots_unique_version UNIQUE(carrier_id,service_id,origin_zone,dest_zone,receiver_area,weight_min_g,weight_max_g,effective_from,version)
);
CREATE INDEX rate_snapshots_history_idx ON rate_snapshots(carrier_id,service_id,origin_zone,dest_zone,weight_min_g,recorded_at DESC);
CREATE INDEX rate_snapshots_job_idx ON rate_snapshots(collection_job_id);

ALTER TABLE rate_collection_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_collection_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY rate_collection_job_read ON rate_collection_jobs FOR SELECT
  USING (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_collection_job_create ON rate_collection_jobs FOR INSERT
  WITH CHECK (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));
CREATE POLICY rate_collection_job_read_guard ON rate_collection_jobs AS RESTRICTIVE FOR SELECT
  USING (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_collection_job_create_guard ON rate_collection_jobs AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));

ALTER TABLE rate_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY rate_snapshot_read ON rate_snapshots FOR SELECT
  USING (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_snapshot_create ON rate_snapshots FOR INSERT
  WITH CHECK (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));
CREATE POLICY rate_snapshot_read_guard ON rate_snapshots AS RESTRICTIVE FOR SELECT
  USING (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_snapshot_create_guard ON rate_snapshots AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));

CREATE FUNCTION orca_rate_collection_job_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Rate collection jobs are immutable' USING ERRCODE='42501';
  END IF;
  IF current_setting('app.actor_scope',true) <> 'PLATFORM'
    OR current_setting('app.orca_action',true) <> 'carrier_purchase.create'
    OR NEW.source <> 'CONTRACT_IMPORT'
    OR NEW.created_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
    OR NEW.environment IS NOT NULL OR NEW.triggered_by <> 'MANUAL'
    OR NEW.status <> 'SUCCEEDED' OR NEW.finished_at IS NULL
    OR NEW.idempotency_key IS NULL OR NEW.record_count < 1 THEN
    RAISE EXCEPTION 'Contract tariff import actor and immutable job evidence required' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rate_collection_job_insert_guard BEFORE INSERT OR UPDATE OR DELETE ON rate_collection_jobs
  FOR EACH ROW EXECUTE FUNCTION orca_rate_collection_job_insert_guard();

CREATE FUNCTION orca_rate_snapshot_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE j rate_collection_jobs%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Rate snapshots are immutable' USING ERRCODE='42501';
  END IF;
  IF current_setting('app.actor_scope',true) <> 'PLATFORM'
    OR current_setting('app.orca_action',true) <> 'carrier_purchase.create' THEN
    RAISE EXCEPTION 'Rate snapshots are append-only platform evidence' USING ERRCODE='42501';
  END IF;
  SELECT * INTO j FROM rate_collection_jobs WHERE id=NEW.collection_job_id;
  IF j.id IS NULL OR j.carrier_id <> NEW.carrier_id OR j.source <> NEW.source
    OR j.environment IS DISTINCT FROM NEW.environment OR j.is_sample <> NEW.is_sample
    OR j.status <> 'SUCCEEDED' OR NEW.version < 1 THEN
    RAISE EXCEPTION 'Rate snapshot must match its completed collection job' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rate_snapshot_insert_guard BEFORE INSERT OR UPDATE OR DELETE ON rate_snapshots
  FOR EACH ROW EXECUTE FUNCTION orca_rate_snapshot_insert_guard();

COMMIT;
