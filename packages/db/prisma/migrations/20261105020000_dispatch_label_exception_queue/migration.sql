BEGIN;
SET LOCAL lock_timeout='10s';

CREATE UNIQUE INDEX operational_exceptions_dispatch_label_open_key
 ON operational_exceptions(aggregate_id,reason_code)
 WHERE reason_code='DISPATCH.LABEL_RETRIES_EXHAUSTED' AND status IN ('OPEN','ASSIGNED');

CREATE FUNCTION public.orca_dispatch_open_label_exception(p_shipment_id uuid,p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s public.shipments%ROWTYPE; job_id uuid:=nullif(current_setting('app.job_id',true),'')::uuid;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
  OR current_setting('app.system_job',true) IS DISTINCT FROM 'dispatch_booking'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update'
  OR p_reason !~ '^[A-Z0-9_.-]{1,100}$' THEN
  RAISE EXCEPTION 'Invalid dispatch label exception context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO s FROM public.shipments WHERE id=p_shipment_id
  AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
  AND (packing_record_id=job_id OR return_order_id=job_id)
  AND booking_state='CONFIRMED' AND label_url IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'DISPATCH_LABEL_RETRY_NOT_AVAILABLE' USING ERRCODE='23514'; END IF;
 INSERT INTO public.operational_exceptions AS target(id,tenant_id,warehouse_id,aggregate_type,aggregate_id,reason_code,status,
  correlation_id,evidence_refs,order_id,updated_at)
 VALUES(gen_random_uuid(),s.tenant_id,s.warehouse_id,'shipment',s.id,'DISPATCH.LABEL_RETRIES_EXHAUSTED','OPEN',
  coalesce(s.booking_ref,s.id::text),jsonb_build_object('shipmentId',s.id,'failureCode',p_reason),
  (SELECT parent_order_id FROM public.fulfillment_orders WHERE id=s.fulfillment_order_id),now())
 ON CONFLICT (aggregate_id,reason_code) WHERE reason_code='DISPATCH.LABEL_RETRIES_EXHAUSTED' AND status IN ('OPEN','ASSIGNED')
 DO UPDATE SET evidence_refs=(target.evidence_refs - 'retryScheduledAt') || EXCLUDED.evidence_refs,
  updated_at=now();
END $$;

CREATE FUNCTION public.orca_dispatch_resolve_label_exception(p_shipment_id uuid,p_resolution text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
  OR current_setting('app.system_job',true) IS DISTINCT FROM 'dispatch_booking'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update'
  OR p_resolution IS DISTINCT FROM 'AUTO:LABEL_READY' THEN
  RAISE EXCEPTION 'Invalid dispatch label resolution context' USING ERRCODE='42501';
 END IF;
 UPDATE public.operational_exceptions e SET status='RESOLVED',resolution_ref=p_resolution,updated_at=now()
  FROM public.shipments s
  WHERE s.id=p_shipment_id AND s.tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
   AND (s.packing_record_id=nullif(current_setting('app.job_id',true),'')::uuid
    OR s.return_order_id=nullif(current_setting('app.job_id',true),'')::uuid)
   AND e.tenant_id=s.tenant_id AND e.warehouse_id=s.warehouse_id AND e.aggregate_type='shipment'
   AND e.aggregate_id=s.id AND e.reason_code='DISPATCH.LABEL_RETRIES_EXHAUSTED' AND e.status IN ('OPEN','ASSIGNED');
END $$;

CREATE FUNCTION public.orca_dispatch_retry_label(p_exception_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions%ROWTYPE; s public.shipments%ROWTYPE;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM' OR actor IS NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update'
  OR NOT public.orca_has_platform_role(ARRAY['ORCA_ADMIN','OPS_DISPATCHER']) THEN
  RAISE EXCEPTION 'Invalid dispatch label retry context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=p_exception_id
  AND reason_code='DISPATCH.LABEL_RETRIES_EXHAUSTED' FOR UPDATE;
 IF NOT FOUND OR NOT public.orca_warehouse_allowed(e.warehouse_id) THEN
  RAISE EXCEPTION 'DISPATCH_LABEL_EXCEPTION_NOT_OWNED' USING ERRCODE='P0002';
 END IF;
 IF e.status<>'ASSIGNED' OR e.assigned_to_platform_user_id IS DISTINCT FROM actor THEN
  RAISE EXCEPTION 'DISPATCH_LABEL_EXCEPTION_NOT_OWNED' USING ERRCODE='23505';
 END IF;
 SELECT * INTO s FROM public.shipments WHERE id=e.aggregate_id AND tenant_id=e.tenant_id
  AND warehouse_id=e.warehouse_id FOR UPDATE;
 IF NOT FOUND OR NOT s.active OR s.booking_state<>'CONFIRMED' OR s.label_url IS NOT NULL OR s.label_retry_count<5 THEN
  RAISE EXCEPTION 'DISPATCH_LABEL_RETRY_NOT_AVAILABLE' USING ERRCODE='23514';
 END IF;
 UPDATE public.shipments SET label_retry_count=0,next_attempt_at=now(),failure_code=NULL,
  version=version+1,updated_at=now() WHERE id=s.id;
 UPDATE public.operational_exceptions SET updated_at=now(),
  evidence_refs=evidence_refs||jsonb_build_object('retryScheduledAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  WHERE id=e.id;
 RETURN jsonb_build_object('id',e.id,'status','ASSIGNED');
END $$;

DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['public.orca_dispatch_open_label_exception(uuid,text)','public.orca_dispatch_resolve_label_exception(uuid,text)','public.orca_dispatch_retry_label(uuid)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_worker_app') THEN
  GRANT EXECUTE ON FUNCTION public.orca_dispatch_open_label_exception(uuid,text) TO orca_worker_app;
  GRANT EXECUTE ON FUNCTION public.orca_dispatch_resolve_label_exception(uuid,text) TO orca_worker_app;
 END IF;
 FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_dispatch_retry_label(uuid) TO %I',r);
  END IF;
 END LOOP;
END $$;

COMMIT;
