-- System-authorized post-delivery returns must carry measurements, never an Ops authorizer,
-- and every reverse-booking guard must accept them alongside Ops authorization.
BEGIN;
CREATE TEMP TABLE return_orders (LIKE public.return_orders INCLUDING DEFAULTS INCLUDING CONSTRAINTS);

INSERT INTO pg_temp.return_orders(id,tenant_id,fulfillment_order_id,origin_warehouse_id,
 return_kind,status,requested_at,external_return_ref,reason,updated_at,reverse_parcel,auto_authorized_at)
 VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
 'POST_DELIVERY','AUTHORIZED',now(),'synthetic-auto','Synthetic auto return',now(),
 '{"weightG":500,"lengthCm":20,"widthCm":15,"heightCm":10}'::jsonb,now());

DO $$ BEGIN
 BEGIN
  INSERT INTO pg_temp.return_orders(id,tenant_id,fulfillment_order_id,origin_warehouse_id,
   return_kind,status,requested_at,external_return_ref,reason,updated_at,auto_authorized_at)
   VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
   'POST_DELIVERY','AUTHORIZED',now(),'synthetic-unmeasured','Synthetic auto return',now(),now());
  RAISE EXCEPTION 'A system-authorized return was accepted without measurements';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 BEGIN
  INSERT INTO pg_temp.return_orders(id,tenant_id,fulfillment_order_id,origin_warehouse_id,
   return_kind,status,requested_at,external_return_ref,reason,updated_at,reverse_parcel,auto_authorized_at)
   VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
   'FAILED_DELIVERY','IN_TRANSIT',now(),'synthetic-failed','Synthetic failed return',now(),
   '{"weightG":500,"lengthCm":20,"widthCm":15,"heightCm":10}'::jsonb,now());
  RAISE EXCEPTION 'A failed-delivery return was marked system-authorized';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 BEGIN
  INSERT INTO pg_temp.return_orders(id,tenant_id,fulfillment_order_id,origin_warehouse_id,
   return_kind,status,requested_at,external_return_ref,reason,updated_at,reverse_parcel,
   auto_authorized_at,authorized_by_platform_user_id)
   VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
   'POST_DELIVERY','AUTHORIZED',now(),'synthetic-double-authorizer','Synthetic auto return',now(),
   '{"weightG":500,"lengthCm":20,"widthCm":15,"heightCm":10}'::jsonb,now(),gen_random_uuid());
  RAISE EXCEPTION 'A system-authorized return was accepted with an Ops authorizer';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 RAISE NOTICE 'PASS: system authorization requires a measured post-delivery return';
END $$;

DO $$ DECLARE fn text; d text; BEGIN
 FOREACH fn IN ARRAY ARRAY[
  'public.orca_dispatch_scope(uuid,uuid)',
  'public.orca_reverse_booking_guard()',
  'public.orca_dispatch_freight_source()',
  'public.orca_request_waybill_cancel(uuid)',
  'public.orca_reverse_cancel_eligibility(uuid,uuid,uuid)'
 ] LOOP
  SELECT pg_get_functiondef(fn::regprocedure) INTO d;
  IF position('auto_authorized_at IS NOT NULL' IN d)=0 THEN
   RAISE EXCEPTION '% does not accept system authorization',fn;
  END IF;
 END LOOP;
 SELECT pg_get_functiondef('public.orca_p3_lifecycle_guard()'::regprocedure) INTO d;
 IF position($t$NEW.status='AUTHORIZED' AND NEW.auto_authorized_at IS NOT NULL AND NEW.reverse_parcel IS NOT NULL$t$ IN d)=0 THEN
  RAISE EXCEPTION 'Lifecycle guard does not admit measured system authorization';
 END IF;
 SELECT pg_get_functiondef('public.orca_p3_outbox_guard()'::regprocedure) INTO d;
 IF position($t$r.auto_authorized_at IS NOT NULL$t$ IN d)=0 THEN
  RAISE EXCEPTION 'Outbox guard does not bind reverse requests to system authorization';
 END IF;
 RAISE NOTICE 'PASS: reverse booking guards accept Ops or measured system authorization';
END $$;
ROLLBACK;
