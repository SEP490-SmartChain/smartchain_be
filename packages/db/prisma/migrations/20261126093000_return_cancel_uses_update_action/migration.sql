-- The database action type admits only read/create/update/delete, so seller cancellation runs as
-- returns.update. Ops authorization is still limited by the route, service roles and the lifecycle
-- transition; the seller branch admits only the transition to CANCELLED.
BEGIN;
SET LOCAL lock_timeout='10s';

CREATE OR REPLACE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF resource='returns' AND operation='update' AND current_setting('app.orca_action',true)='returns.update'
  AND current_setting('app.actor_scope',true)='TENANT' AND nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  AND nullif(current_setting('app.platform_user',true),'') IS NULL AND seller IS NOT NULL
  AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']) THEN
  RETURN true;
 END IF;
 RETURN public.orca_resource_allowed_before_return_cancel(resource,seller,warehouse,operation);
END $$;

DO $$ DECLARE d text; old_text text:=$t$IF a='returns.cancel' AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']) AND OLD.status IN ('REQUESTED','AUTHORIZED')$t$;
BEGIN
 SELECT pg_get_functiondef('public.orca_p3_lifecycle_guard()'::regprocedure) INTO d;
 IF position(old_text IN d)=0 THEN RAISE EXCEPTION 'Expected seller cancel branch was not found'; END IF;
 d=replace(d,old_text,$t$IF a='returns.update' AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']) AND OLD.status IN ('REQUESTED','AUTHORIZED')$t$);
 EXECUTE d;
END $$;

COMMIT;
