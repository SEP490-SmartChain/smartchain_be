BEGIN;
SET LOCAL lock_timeout = '5s';

-- An operator may delete a proposal that was never applied (PENDING or REJECTED). Approved proposals
-- stay: their published rule IDs are what the next approval disables. Deleting runs under the same
-- carrier_purchase.update permission as rejecting, and first returns the proposal's price alerts to
-- OPEN so the next proposal picks them up again.

CREATE OR REPLACE FUNCTION orca_rate_rule_proposal_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF current_setting('app.actor_scope',true)<>'PLATFORM'
      OR current_setting('app.orca_action',true)<>'carrier_purchase.update'
      OR OLD.status='APPROVED' THEN
      RAISE EXCEPTION 'Only a proposal that was not approved can be deleted' USING ERRCODE='42501';
    END IF;
    RETURN OLD;
  END IF;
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

CREATE OR REPLACE FUNCTION orca_rate_change_alert_guard() RETURNS trigger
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
    OR NEW.old_price_vnd<>OLD.old_price_vnd OR NEW.new_price_vnd<>OLD.new_price_vnd OR NEW.delta_pct<>OLD.delta_pct THEN
    RAISE EXCEPTION 'Invalid rate change alert transition' USING ERRCODE='42501';
  END IF;
  IF OLD.status='OPEN' AND NEW.status IN ('PROPOSED','DISMISSED') THEN RETURN NEW; END IF;
  -- Released when the proposal it belongs to is deleted; an approved proposal cannot be deleted.
  IF OLD.status='PROPOSED' AND NEW.status='OPEN' AND NEW.proposal_id IS NULL
    AND EXISTS (SELECT 1 FROM rate_rule_proposals p WHERE p.id=OLD.proposal_id AND p.status<>'APPROVED') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Invalid rate change alert transition' USING ERRCODE='42501';
END $$;

CREATE POLICY rate_rule_proposals_delete ON rate_rule_proposals FOR DELETE
  USING(public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));
CREATE POLICY rate_rule_proposals_delete_guard ON rate_rule_proposals AS RESTRICTIVE FOR DELETE
  USING(current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_resource_allowed('carrier_purchase',NULL,NULL,'update'));

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
    GRANT DELETE ON rate_rule_proposals TO orca_app;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
    GRANT DELETE ON rate_rule_proposals TO app_user;
  END IF;
END $$;

COMMIT;
