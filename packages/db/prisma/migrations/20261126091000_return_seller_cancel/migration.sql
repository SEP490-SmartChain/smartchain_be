-- A seller may cancel its own post-delivery request while the parcel has not physically arrived
-- and no reverse waybill has been booked. RLS admits this single seller update on returns only
-- through the returns.update action; the lifecycle guard then limits the change to one
-- transition. The current resource rule is preserved under a new name, so existing policies
-- keep resolving the same function OID.
BEGIN;
SET LOCAL lock_timeout='10s';

DO $$ DECLARE d text;
BEGIN
 SELECT pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure) INTO d;
 IF position('CREATE OR REPLACE FUNCTION public.orca_resource_allowed(' IN d)=0 THEN
  RAISE EXCEPTION 'Expected orca_resource_allowed definition was not found';
 END IF;
 EXECUTE replace(d,'CREATE OR REPLACE FUNCTION public.orca_resource_allowed(','CREATE FUNCTION public.orca_resource_allowed_before_return_cancel(');
END $$;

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

DO $$ DECLARE d text; old_text text:=$t$IF a='returns.update' AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']) AND OLD.status='REQUESTED'$t$;
BEGIN
 SELECT pg_get_functiondef('public.orca_p3_lifecycle_guard()'::regprocedure) INTO d;
 IF position(old_text IN d)=0 THEN RAISE EXCEPTION 'Expected return authorize transition was not found'; END IF;
 d=replace(d,old_text,$t$IF a='returns.update' AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']) AND OLD.status IN ('REQUESTED','AUTHORIZED') AND OLD.arrived_at IS NULL AND NEW.status='CANCELLED' AND NOT EXISTS(SELECT 1 FROM public.shipments s WHERE s.return_order_id=OLD.id AND s.direction='RETURN') THEN mutable=mutable||ARRAY['status']; ELSIF a='returns.update' AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']) AND OLD.status='REQUESTED'$t$);
 EXECUTE d;
END $$;

COMMIT;
