-- Seller cancellation runs as returns.update and is admitted only for the transition to CANCELLED
-- of an unarrived, unbooked return; the RLS wrapper admits a seller update on returns for that
-- action and tenant scope only.
BEGIN;
DO $$ DECLARE d text; BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid
   WHERE t.typname='ReturnStatus' AND e.enumlabel='CANCELLED') THEN
  RAISE EXCEPTION 'ReturnStatus lacks CANCELLED';
 END IF;
 IF to_regprocedure('public.orca_resource_allowed_before_return_cancel(text,uuid,uuid,text)') IS NULL THEN
  RAISE EXCEPTION 'Previous resource rule was not preserved';
 END IF;
 SELECT pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure) INTO d;
 IF position($t$resource='returns' AND operation='update' AND current_setting('app.orca_action',true)='returns.update'$t$ IN d)=0 THEN
  RAISE EXCEPTION 'Seller returns cancel wrapper was not installed';
 END IF;
 SELECT pg_get_functiondef('public.orca_p3_lifecycle_guard()'::regprocedure) INTO d;
 IF position($t$IF a='returns.update' AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])$t$ IN d)=0 THEN
  RAISE EXCEPTION 'Lifecycle guard does not admit seller cancellation';
 END IF;
 IF position($t$NEW.status='CANCELLED' AND NOT EXISTS(SELECT 1 FROM public.shipments s WHERE s.return_order_id=OLD.id AND s.direction='RETURN')$t$ IN d)=0 THEN
  RAISE EXCEPTION 'Lifecycle guard does not limit seller cancellation to unbooked, unarrived returns';
 END IF;
 RAISE NOTICE 'PASS: seller cancellation is limited to unarrived, unbooked returns';
END $$;
ROLLBACK;
