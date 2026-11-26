-- Post-delivery returns that pass the 7-day window and quantity checks are authorized by the
-- system at request time, using the original parcel's packing measurements (or catalog
-- dimensions for a partial return). Ops authorization remains for requests without measurable
-- parcels. Every guard that required an Ops authorizer now also accepts this system marker.
BEGIN;
SET LOCAL lock_timeout='10s';

ALTER TABLE return_orders ADD COLUMN auto_authorized_at timestamptz;
ALTER TABLE return_orders ADD CONSTRAINT return_auto_authorization_check CHECK (
 auto_authorized_at IS NULL OR (
  return_kind='POST_DELIVERY' AND authorized_by_platform_user_id IS NULL AND reverse_parcel IS NOT NULL
 )
);

-- Seller/Ops request may insert either an open request or a system-authorized measured request.
DO $$ DECLARE d text; old_text text:=$t$NEW.status='REQUESTED' AND NEW.arrived_at IS NULL AND NEW.authorized_by_platform_user_id IS NULL AND NEW.pickup_address IS NOT NULL$t$;
BEGIN
 SELECT pg_get_functiondef('public.orca_p3_lifecycle_guard()'::regprocedure) INTO d;
 IF position(old_text IN d)=0 THEN RAISE EXCEPTION 'Expected return request insert guard was not found'; END IF;
 d=replace(d,old_text,$t$NEW.arrived_at IS NULL AND NEW.authorized_by_platform_user_id IS NULL AND NEW.pickup_address IS NOT NULL AND ((NEW.status='REQUESTED' AND NEW.auto_authorized_at IS NULL) OR (NEW.status='AUTHORIZED' AND NEW.auto_authorized_at IS NOT NULL AND NEW.reverse_parcel IS NOT NULL))$t$);
 old_text:=$t$r.status='REQUESTED' AND r.return_kind='POST_DELIVERY'$t$;
 IF position(old_text IN d)=0 THEN RAISE EXCEPTION 'Expected return line insert guard was not found'; END IF;
 d=replace(d,old_text,$t$(r.status='REQUESTED' OR (r.status='AUTHORIZED' AND r.auto_authorized_at IS NOT NULL AND r.reverse_parcel IS NOT NULL)) AND r.return_kind='POST_DELIVERY'$t$);
 EXECUTE d;
END $$;

-- This read model exposes only the original parcel in the current seller/warehouse scope.
CREATE POLICY return_request_packing_read ON packing_records FOR SELECT
 USING (current_setting('app.orca_action',true)='returns.create'
  AND public.orca_p3_actor(tenant_id,warehouse_id));

-- The request transaction may queue reverse booking only for its own system-authorized return.
DO $$ DECLARE d text; old_text text:=$t$(a='returns.create' AND NEW.type='return.requested')$t$;
BEGIN
 SELECT pg_get_functiondef('public.orca_p3_outbox_guard()'::regprocedure) INTO d;
 IF position(old_text IN d)=0 THEN RAISE EXCEPTION 'Expected return outbox guard was not found'; END IF;
 d=replace(d,old_text,$t$(a='returns.create' AND (NEW.type='return.requested' OR (NEW.type='return.reverse_requested' AND EXISTS(SELECT 1 FROM public.return_orders r WHERE r.id=NEW.aggregate_id AND r.tenant_id=NEW.tenant_id AND r.status='AUTHORIZED' AND r.auto_authorized_at IS NOT NULL))))$t$);
 EXECUTE d;
END $$;

-- Reverse booking, freight posting and cancellation accept either authorization source.
DO $$ DECLARE fn text; d text; n integer;
BEGIN
 FOREACH fn IN ARRAY ARRAY[
  'public.orca_dispatch_scope(uuid,uuid)',
  'public.orca_reverse_booking_guard()',
  'public.orca_dispatch_freight_source()',
  'public.orca_request_waybill_cancel(uuid)',
  'public.orca_reverse_cancel_eligibility(uuid,uuid,uuid)'
 ] LOOP
  SELECT pg_get_functiondef(fn::regprocedure) INTO d;
  n=(length(d)-length(replace(d,'authorized_by_platform_user_id IS NOT NULL','')))/length('authorized_by_platform_user_id IS NOT NULL');
  IF n=0 THEN RAISE EXCEPTION 'Expected authorization predicate was not found in %',fn; END IF;
  d=replace(d,'ro.authorized_by_platform_user_id IS NOT NULL','(ro.authorized_by_platform_user_id IS NOT NULL OR ro.auto_authorized_at IS NOT NULL)');
  d=replace(d,'r.authorized_by_platform_user_id IS NOT NULL','(r.authorized_by_platform_user_id IS NOT NULL OR r.auto_authorized_at IS NOT NULL)');
  IF (length(d)-length(replace(d,'auto_authorized_at IS NOT NULL','')))/length('auto_authorized_at IS NOT NULL')<>n THEN
   RAISE EXCEPTION 'Unqualified authorization predicate remains in %',fn;
  END IF;
  EXECUTE d;
 END LOOP;
END $$;

COMMIT;
