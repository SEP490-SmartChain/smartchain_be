BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TYPE "RateScenarioSource" AS ENUM ('AUTO','MANUAL');
ALTER TABLE rate_collection_scenarios
  ADD COLUMN is_cod boolean NOT NULL DEFAULT false,
  ADD COLUMN source_kind "RateScenarioSource" NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN sample_group_id varchar(160),
  ADD COLUMN sample_order_count integer NOT NULL DEFAULT 0 CHECK(sample_order_count >= 0),
  ADD COLUMN origin_warehouse_id uuid REFERENCES warehouses(id) ON DELETE RESTRICT,
  ALTER COLUMN created_by_platform_user_id DROP NOT NULL;
ALTER TABLE rate_collection_scenarios
  ADD CONSTRAINT rate_collection_scenario_cod_consistency CHECK(is_cod=(cod_value_vnd>0));
CREATE UNIQUE INDEX rate_collection_scenario_auto_group_unique
  ON rate_collection_scenarios(carrier_id,service_id,sample_group_id)
  WHERE source_kind='AUTO' AND sample_group_id IS NOT NULL;
CREATE INDEX rate_collection_scenario_planner_source_idx
  ON rate_collection_scenarios(carrier_id,source_kind,is_active);

CREATE TABLE rate_sample_planner_configs (
  id varchar(32) PRIMARY KEY DEFAULT 'default',
  fallback_weight_points_g integer[] NOT NULL,
  default_routes jsonb NOT NULL CHECK(jsonb_typeof(default_routes)='array'),
  threshold_offsets_g integer[] NOT NULL DEFAULT ARRAY[1],
  history_lookback_days integer NOT NULL DEFAULT 90 CHECK(history_lookback_days BETWEEN 1 AND 365),
  max_history_groups integer NOT NULL DEFAULT 500 CHECK(max_history_groups BETWEEN 1 AND 10000),
  max_samples_per_warehouse integer NOT NULL DEFAULT 200 CHECK(max_samples_per_warehouse BETWEEN 1 AND 2000),
  max_samples_per_carrier integer NOT NULL DEFAULT 500 CHECK(max_samples_per_carrier BETWEEN 1 AND 500),
  max_total_samples integer NOT NULL DEFAULT 10000 CHECK(max_total_samples BETWEEN 1 AND 50000),
  default_length_cm integer NOT NULL DEFAULT 10 CHECK(default_length_cm BETWEEN 1 AND 500),
  default_width_cm integer NOT NULL DEFAULT 10 CHECK(default_width_cm BETWEEN 1 AND 500),
  default_height_cm integer NOT NULL DEFAULT 10 CHECK(default_height_cm BETWEEN 1 AND 500),
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  updated_by_platform_user_id uuid REFERENCES platform_users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_sample_config_weights_valid CHECK (
    cardinality(fallback_weight_points_g) BETWEEN 1 AND 20 AND
    array_position(fallback_weight_points_g,NULL) IS NULL
  ),
  CONSTRAINT rate_sample_config_offsets_valid CHECK (
    cardinality(threshold_offsets_g) BETWEEN 1 AND 10 AND
    array_position(threshold_offsets_g,NULL) IS NULL
  )
);
INSERT INTO rate_sample_planner_configs(id,fallback_weight_points_g,default_routes)
VALUES ('default',ARRAY[500,1000,2000,5000],'[]'::jsonb)
ON CONFLICT(id) DO NOTHING;

ALTER TABLE rate_sample_planner_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_sample_planner_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY rate_sample_planner_config_read ON rate_sample_planner_configs FOR SELECT
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_sample_planner_config_update ON rate_sample_planner_configs FOR UPDATE
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));
CREATE POLICY rate_sample_planner_config_read_guard ON rate_sample_planner_configs AS RESTRICTIVE FOR SELECT
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_sample_planner_config_update_guard ON rate_sample_planner_configs AS RESTRICTIVE FOR UPDATE
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
    GRANT SELECT,UPDATE ON rate_sample_planner_configs TO orca_app;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
    GRANT SELECT,UPDATE ON rate_sample_planner_configs TO app_user;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_worker_app') THEN
    GRANT SELECT ON rate_sample_planner_configs TO orca_worker_app;
  END IF;
END $$;

CREATE FUNCTION orca_rate_sample_planner_config_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP<>'UPDATE' OR current_setting('app.actor_scope',true)<>'PLATFORM'
    OR current_setting('app.orca_action',true)<>'carrier_purchase.update'
    OR NEW.id<>OLD.id OR NEW.version<>OLD.version+1
    OR NEW.updated_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
    OR NEW.updated_at<=OLD.updated_at THEN
    RAISE EXCEPTION 'Planner config must be versioned by a platform actor' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rate_sample_planner_config_guard BEFORE UPDATE OR DELETE ON rate_sample_planner_configs
  FOR EACH ROW EXECUTE FUNCTION orca_rate_sample_planner_config_guard();

CREATE OR REPLACE FUNCTION orca_rate_collection_scenario_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Rate scenarios must be deactivated, not deleted' USING ERRCODE='42501'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.source_kind='MANUAL' THEN
      IF current_setting('app.actor_scope',true)<>'PLATFORM'
        OR current_setting('app.orca_action',true)<>'carrier_purchase.create'
        OR NEW.created_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
        OR NEW.sample_group_id IS NOT NULL OR NEW.sample_order_count<>0 THEN
        RAISE EXCEPTION 'Manual sample route requires a platform actor and no planner provenance' USING ERRCODE='42501';
      END IF;
    ELSIF current_setting('app.actor_scope',true)<>'SYSTEM'
      OR current_setting('app.system_job',true)<>'rate_collection'
      OR current_setting('app.orca_action',true)<>'carrier_purchase.create'
      OR NEW.created_by_platform_user_id IS NOT NULL OR NEW.sample_group_id IS NULL THEN
      RAISE EXCEPTION 'Automatic sample routes require the scoped planner worker' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF current_setting('app.actor_scope',true)='SYSTEM'
    AND current_setting('app.system_job',true)='rate_collection'
    AND current_setting('app.orca_action',true)='carrier_purchase.update'
    AND OLD.source_kind='AUTO' AND NEW.source_kind='AUTO'
    AND NEW.id=OLD.id AND NEW.carrier_id=OLD.carrier_id AND NEW.service_id=OLD.service_id
    AND NEW.name=OLD.name AND NEW.created_by_platform_user_id IS NULL
    AND NEW.is_active=OLD.is_active AND NEW.sample_group_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF current_setting('app.actor_scope',true)='PLATFORM'
    AND current_setting('app.orca_action',true)='carrier_purchase.update'
    AND NEW.id=OLD.id AND NEW.carrier_id=OLD.carrier_id AND NEW.service_id=OLD.service_id
    AND NEW.name=OLD.name AND NEW.origin_zone=OLD.origin_zone AND NEW.dest_zone=OLD.dest_zone
    AND NEW.receiver_area=OLD.receiver_area AND NEW.origin_division_code=OLD.origin_division_code
    AND NEW.destination_division_code=OLD.destination_division_code AND NEW.weight_g=OLD.weight_g
    AND NEW.length_cm=OLD.length_cm AND NEW.width_cm=OLD.width_cm AND NEW.height_cm=OLD.height_cm
    AND NEW.declared_value_vnd=OLD.declared_value_vnd AND NEW.cod_value_vnd=OLD.cod_value_vnd
    AND NEW.is_cod=OLD.is_cod AND NEW.source_kind=OLD.source_kind
    AND NEW.sample_group_id IS NOT DISTINCT FROM OLD.sample_group_id
    AND NEW.sample_order_count=OLD.sample_order_count AND NEW.origin_warehouse_id IS NOT DISTINCT FROM OLD.origin_warehouse_id
    AND NEW.is_sample=OLD.is_sample AND NEW.created_by_platform_user_id IS NOT DISTINCT FROM OLD.created_by_platform_user_id THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Automatic routes are planner-owned; manual routes are immutable after creation' USING ERRCODE='42501';
END $$;

COMMIT;
