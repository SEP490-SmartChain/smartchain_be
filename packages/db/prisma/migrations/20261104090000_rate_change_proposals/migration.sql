BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TYPE "RateChangeAlertStatus" AS ENUM ('OPEN','PROPOSED','DISMISSED');
CREATE TYPE "RateProposalStatus" AS ENUM ('PENDING','APPROVED','REJECTED');
CREATE TYPE "RateOptimizationObjective" AS ENUM ('CHEAPEST','FASTEST','BALANCED');

CREATE TABLE rate_rule_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  objective "RateOptimizationObjective" NOT NULL,
  status "RateProposalStatus" NOT NULL DEFAULT 'PENDING',
  basis jsonb NOT NULL CHECK (jsonb_typeof(basis)='object'),
  proposed_rules jsonb NOT NULL CHECK (jsonb_typeof(proposed_rules)='array'),
  decisions jsonb NOT NULL CHECK (jsonb_typeof(decisions)='array'),
  summary jsonb NOT NULL CHECK (jsonb_typeof(summary)='object'),
  scenario_count integer NOT NULL CHECK (scenario_count >= 1),
  expected_saving_pct numeric(7,2),
  is_sample boolean NOT NULL DEFAULT true,
  created_by_platform_user_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT,
  decided_by_platform_user_id uuid REFERENCES platform_users(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decision_note varchar(500),
  published_rule_ids jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(published_rule_ids)='array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_rule_proposal_decision_shape CHECK (
    (status='PENDING' AND decided_at IS NULL AND decided_by_platform_user_id IS NULL)
    OR (status<>'PENDING' AND decided_at IS NOT NULL AND decided_by_platform_user_id IS NOT NULL)
  )
);
CREATE INDEX rate_rule_proposals_status_time_idx ON rate_rule_proposals(status, created_at DESC);

CREATE TABLE rate_change_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_job_id uuid NOT NULL REFERENCES rate_collection_jobs(id) ON DELETE RESTRICT,
  previous_job_id uuid NOT NULL REFERENCES rate_collection_jobs(id) ON DELETE RESTRICT,
  scenario_id uuid NOT NULL REFERENCES rate_collection_scenarios(id) ON DELETE RESTRICT,
  carrier_id uuid NOT NULL REFERENCES carriers(id) ON DELETE RESTRICT,
  service_id uuid NOT NULL,
  old_price_vnd numeric(14,2) NOT NULL CHECK (old_price_vnd >= 0),
  new_price_vnd numeric(14,2) NOT NULL CHECK (new_price_vnd >= 0),
  delta_pct numeric(8,2) NOT NULL,
  threshold_pct numeric(5,2) NOT NULL CHECK (threshold_pct > 0),
  status "RateChangeAlertStatus" NOT NULL DEFAULT 'OPEN',
  proposal_id uuid REFERENCES rate_rule_proposals(id) ON DELETE RESTRICT,
  is_sample boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_change_alert_service_fk FOREIGN KEY(carrier_id,service_id)
    REFERENCES carrier_services(carrier_id,id) ON DELETE RESTRICT,
  CONSTRAINT rate_change_alert_job_scenario_unique UNIQUE(collection_job_id,scenario_id),
  CONSTRAINT rate_change_alert_changed CHECK (old_price_vnd <> new_price_vnd)
);
CREATE INDEX rate_change_alerts_status_time_idx ON rate_change_alerts(status, created_at DESC);
CREATE INDEX rate_change_alerts_job_idx ON rate_change_alerts(collection_job_id);

ALTER TABLE rate_rule_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_rule_proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY rate_rule_proposals_read ON rate_rule_proposals FOR SELECT
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_rule_proposals_create ON rate_rule_proposals FOR INSERT
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));
CREATE POLICY rate_rule_proposals_update ON rate_rule_proposals FOR UPDATE
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));
CREATE POLICY rate_rule_proposals_read_guard ON rate_rule_proposals AS RESTRICTIVE FOR SELECT
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_rule_proposals_create_guard ON rate_rule_proposals AS RESTRICTIVE FOR INSERT
  WITH CHECK(current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));
CREATE POLICY rate_rule_proposals_update_guard ON rate_rule_proposals AS RESTRICTIVE FOR UPDATE
  USING(current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK(current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));

ALTER TABLE rate_change_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_change_alerts FORCE ROW LEVEL SECURITY;
CREATE POLICY rate_change_alerts_read ON rate_change_alerts FOR SELECT
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_change_alerts_create ON rate_change_alerts FOR INSERT
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));
CREATE POLICY rate_change_alerts_update ON rate_change_alerts FOR UPDATE
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));
CREATE POLICY rate_change_alerts_read_guard ON rate_change_alerts AS RESTRICTIVE FOR SELECT
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'read'));
CREATE POLICY rate_change_alerts_create_guard ON rate_change_alerts AS RESTRICTIVE FOR INSERT
  WITH CHECK(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'create'));
CREATE POLICY rate_change_alerts_update_guard ON rate_change_alerts AS RESTRICTIVE FOR UPDATE
  USING(current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'))
  WITH CHECK(current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));

-- Alerts are written by the collection worker; a decision on a proposal is a one-way transition.
CREATE FUNCTION orca_rate_change_alert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Rate change alerts are append-only evidence' USING ERRCODE='42501'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'OPEN' OR NEW.proposal_id IS NOT NULL OR NOT (
      (current_setting('app.actor_scope',true)='SYSTEM'
        AND current_setting('app.system_job',true)='rate_collection'
        AND current_setting('app.orca_action',true)='carrier_purchase.create')
      OR (current_setting('app.actor_scope',true)='PLATFORM'
        AND current_setting('app.orca_action',true)='carrier_purchase.create')) THEN
      RAISE EXCEPTION 'Rate change alerts must be opened by the collection worker' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF current_setting('app.actor_scope',true)<>'PLATFORM'
    OR current_setting('app.orca_action',true)<>'carrier_purchase.update'
    OR NEW.id<>OLD.id OR NEW.collection_job_id<>OLD.collection_job_id OR NEW.scenario_id<>OLD.scenario_id
    OR NEW.old_price_vnd<>OLD.old_price_vnd OR NEW.new_price_vnd<>OLD.new_price_vnd OR NEW.delta_pct<>OLD.delta_pct
    OR OLD.status<>'OPEN' OR NEW.status NOT IN ('PROPOSED','DISMISSED') THEN
    RAISE EXCEPTION 'Invalid rate change alert transition' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rate_change_alert_guard BEFORE INSERT OR UPDATE OR DELETE ON rate_change_alerts
  FOR EACH ROW EXECUTE FUNCTION orca_rate_change_alert_guard();

CREATE FUNCTION orca_rate_rule_proposal_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Rate rule proposals are append-only evidence' USING ERRCODE='42501'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'PENDING' OR current_setting('app.actor_scope',true)<>'PLATFORM'
      OR current_setting('app.orca_action',true)<>'carrier_purchase.create'
      OR NEW.created_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid THEN
      RAISE EXCEPTION 'A rate rule proposal must be created by a platform actor' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF current_setting('app.actor_scope',true)<>'PLATFORM'
    OR current_setting('app.orca_action',true)<>'carrier_purchase.update'
    OR OLD.status<>'PENDING' OR NEW.status NOT IN ('APPROVED','REJECTED')
    OR NEW.decided_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
    OR NEW.id<>OLD.id OR NEW.objective<>OLD.objective OR NEW.basis<>OLD.basis
    OR NEW.proposed_rules<>OLD.proposed_rules OR NEW.decisions<>OLD.decisions
    OR NEW.created_by_platform_user_id<>OLD.created_by_platform_user_id THEN
    RAISE EXCEPTION 'A decided rate rule proposal is immutable' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rate_rule_proposal_guard BEFORE INSERT OR UPDATE OR DELETE ON rate_rule_proposals
  FOR EACH ROW EXECUTE FUNCTION orca_rate_rule_proposal_guard();

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
    GRANT SELECT,INSERT,UPDATE ON rate_change_alerts,rate_rule_proposals TO orca_app;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
    GRANT SELECT,INSERT,UPDATE ON rate_change_alerts,rate_rule_proposals TO app_user;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_worker_app') THEN
    GRANT SELECT,INSERT ON rate_change_alerts TO orca_worker_app;
    GRANT SELECT ON rate_rule_proposals TO orca_worker_app;
  END IF;
END $$;

COMMIT;
