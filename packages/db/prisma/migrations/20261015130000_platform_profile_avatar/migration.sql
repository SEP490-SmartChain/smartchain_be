-- UC-16: persist own-profile fields for ORCA staff without a seller workspace.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE platform_users ADD COLUMN phone text, ADD COLUMN avatar_url text;

-- Preserve all existing resource grants; extend only own-profile audit writes.
DO $migration$
DECLARE definition text; insertion integer;
BEGIN
  SELECT pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure) INTO definition;
  insertion := strpos(definition, 'BEGIN') + length('BEGIN');
  definition := overlay(definition placing $branch$
  IF current_setting('app.orca_action',true)='profile.update'
    AND current_setting('app.actor_scope',true)='PLATFORM' THEN
    RETURN seller IS NULL
      AND nullif(current_setting('app.current_tenant',true),'') IS NULL
      AND nullif(current_setting('app.seller_user',true),'') IS NULL
      AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN','OPS_DISPATCHER','WAREHOUSE_MANAGER','WAREHOUSE_STAFF','ORCA_ACCOUNTANT'])
      AND ((resource='profile' AND operation='update') OR (resource='outbox' AND operation='create'));
  END IF;
  $branch$ from insertion for 0);
  EXECUTE definition;
END $migration$;

CREATE OR REPLACE FUNCTION orca_outbox_profile_scope_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_setting('app.orca_action', true) = 'profile.update' THEN
    IF current_setting('app.actor_scope', true) = 'PLATFORM' THEN
      IF NEW.owner_scope <> 'PLATFORM' OR NEW.tenant_id IS NOT NULL
        OR NEW.aggregate_type <> 'platform_user' OR NEW.type <> 'platform_user.profile_updated'
        OR NEW.aggregate_id IS DISTINCT FROM nullif(current_setting('app.platform_user', true), '')::uuid THEN
        RAISE EXCEPTION 'profile.update may only audit the actor''s own platform profile' USING ERRCODE = '42501';
      END IF;
    ELSIF current_setting('app.actor_scope', true) = 'TENANT' THEN
      IF NEW.owner_scope <> 'TENANT'
        OR NEW.tenant_id IS DISTINCT FROM nullif(current_setting('app.current_tenant', true), '')::uuid
        OR NEW.aggregate_type <> 'user' OR NEW.type <> 'user.profile_updated'
        OR NEW.aggregate_id IS DISTINCT FROM nullif(current_setting('app.seller_user', true), '')::uuid THEN
        RAISE EXCEPTION 'profile.update may only audit the actor''s own seller profile' USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'profile.update requires a human actor' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Auth tables have a separate access model. Constrain this action to its own row
-- and profile columns without changing login/reset/session operations.
CREATE FUNCTION orca_platform_profile_scope_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_setting('app.orca_action', true) = 'profile.update' THEN
    IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'PLATFORM'
      OR nullif(current_setting('app.seller_user', true), '') IS NOT NULL
      OR OLD.id IS DISTINCT FROM nullif(current_setting('app.platform_user', true), '')::uuid
      OR NOT public.orca_has_platform_role(ARRAY['ORCA_ADMIN','OPS_DISPATCHER','WAREHOUSE_MANAGER','WAREHOUSE_STAFF','ORCA_ACCOUNTANT'])
      OR (to_jsonb(NEW) - ARRAY['full_name','phone','avatar_url','updated_at'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['full_name','phone','avatar_url','updated_at']) THEN
      RAISE EXCEPTION 'profile.update may only change own platform profile fields' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER orca_platform_profile_scope BEFORE UPDATE ON platform_users
  FOR EACH ROW EXECUTE FUNCTION orca_platform_profile_scope_guard();

COMMIT;
