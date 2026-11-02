BEGIN;
SET LOCAL lock_timeout='3s';
-- Read-only preflight uses the same source guards as recovery. Authorization and
-- row state are rechecked under the write lock by the recovery command.
CREATE FUNCTION orca_order_exception_can_retry(exception_ref uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions; o public.orders;
BEGIN
 IF public.orca_exception_authorized(exception_ref,false) IS NOT TRUE THEN RETURN false; END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF lower(e.aggregate_type)<>'order' OR e.status='RESOLVED' THEN RETURN false; END IF;
 SELECT * INTO o FROM public.orders WHERE id=coalesce(e.order_id,e.aggregate_id) AND tenant_id=e.tenant_id;
 IF o.id IS NULL OR NOT EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=o.tenant_id AND t.status='ACTIVE' AND t.deleted_at IS NULL)
 OR EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id) THEN RETURN false; END IF;
 RETURN coalesce(
 (o.status='FAILED' AND (o.hold_reason IS NULL OR o.hold_reason='VALIDATION_FAILED'))
 OR (o.status='MANUAL_REVIEW' AND (o.hold_reason IS NULL OR o.hold_reason LIKE 'ALLOCATION%' OR o.hold_reason='PARCEL_LIMIT'))
 OR (o.status='RECEIVED' AND o.hold_reason IS NULL AND e.evidence_refs->>'queueKind'='NORMALIZE' AND e.evidence_refs->>'queueState' IN ('FAILED','DLQ'))
 OR (o.status::text IN ('VALIDATED','BACKORDER') AND o.hold_reason IS NULL AND e.evidence_refs->>'queueKind'='ALLOCATE' AND e.evidence_refs->>'queueState' IN ('FAILED','DLQ')),false);
END $$;
REVOKE ALL ON FUNCTION orca_order_exception_can_retry(uuid) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_order_exception_can_retry(uuid) TO %I',principal); END IF;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION orca_order_exception_recover(exception_ref uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions;o public.orders;next_state public."OrderStatus";job_kind text;
BEGIN
 IF public.orca_exception_authorized(exception_ref,true) IS NOT TRUE THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF lower(e.aggregate_type)<>'order' OR e.status='RESOLVED' THEN RETURN jsonb_build_object('error','RETRY_UNSUPPORTED'); END IF;
 SELECT * INTO o FROM public.orders WHERE id=coalesce(e.order_id,e.aggregate_id) AND tenant_id=e.tenant_id FOR UPDATE;
 IF o.id IS NULL OR NOT EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=o.tenant_id AND t.status='ACTIVE' AND t.deleted_at IS NULL)
 THEN RETURN jsonb_build_object('error','SOURCE_UNAVAILABLE'); END IF;
 IF EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id)
 THEN RETURN jsonb_build_object('error','EXECUTION_EXISTS'); END IF;
 IF o.status='FAILED' AND (o.hold_reason IS NULL OR o.hold_reason='VALIDATION_FAILED') THEN next_state:='RECEIVED';job_kind:='NORMALIZE';
 ELSIF o.status='MANUAL_REVIEW' AND (o.hold_reason IS NULL OR o.hold_reason LIKE 'ALLOCATION%' OR o.hold_reason='PARCEL_LIMIT') THEN next_state:='VALIDATED';job_kind:='ALLOCATE';
 ELSIF o.status='RECEIVED' AND o.hold_reason IS NULL AND e.evidence_refs->>'queueKind'='NORMALIZE'
  AND e.evidence_refs->>'queueState' IN ('FAILED','DLQ') THEN next_state:='RECEIVED';job_kind:='NORMALIZE';
 ELSIF o.status::text IN ('VALIDATED','BACKORDER') AND o.hold_reason IS NULL AND e.evidence_refs->>'queueKind'='ALLOCATE'
  AND e.evidence_refs->>'queueState' IN ('FAILED','DLQ') THEN next_state:='VALIDATED';job_kind:='ALLOCATE';
 ELSE RETURN jsonb_build_object('error','SOURCE_STATE_CHANGED'); END IF;
 UPDATE public.orders SET status=next_state,hold_reason=NULL,version=version+1,updated_at=now() WHERE id=o.id;
 INSERT INTO public.order_status_history(id,tenant_id,order_id,from_status,to_status,reason,actor_scope,changed_by_platform_user_id,system_reference,updated_at)
 VALUES(gen_random_uuid(),o.tenant_id,o.id,o.status,next_state,'OPERATIONS.RETRY_REQUESTED','PLATFORM',nullif(current_setting('app.platform_user',true),'')::uuid,exception_ref::text,now());
 RETURN jsonb_build_object('kind',job_kind,'tenantId',o.tenant_id,'orderId',o.id);
END $$;

CREATE OR REPLACE FUNCTION orca_operations_collect_jobs(events jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE item jsonb;fingerprint text;observed_kind text;state text;ref uuid;seller uuid;warehouse uuid;aggregate_kind text;aggregate_ref uuid;parent uuid;handled integer:=0;
BEGIN
 IF public.orca_operations_worker('exception_collect','exception.create') IS NOT TRUE THEN RAISE EXCEPTION 'Invalid operations collector' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(events) IS DISTINCT FROM 'array' OR jsonb_array_length(events)>500 THEN RAISE EXCEPTION 'Invalid collection batch' USING ERRCODE='22023'; END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(events) LOOP
  fingerprint:=item->>'fingerprint';observed_kind:=item->>'kind';state:=item->>'state';
  IF fingerprint IS NULL OR fingerprint !~ '^[0-9a-f]{64}$' OR observed_kind IS NULL OR observed_kind NOT IN ('NORMALIZE','ALLOCATE','DISPATCH','PICK_WAVE','OTHER')
   OR state IS NULL OR state NOT IN ('FAILED','DLQ','COMPLETED') THEN RAISE EXCEPTION 'Invalid sanitized job metadata' USING ERRCODE='22023'; END IF;
  IF state='COMPLETED' THEN
   UPDATE public.operational_exceptions SET evidence_refs=evidence_refs||jsonb_build_object('queueState','COMPLETED'),version=version+1,updated_at=now()
    WHERE aggregate_type='queue' AND source_key='queue:'||fingerprint AND evidence_refs->>'queueState' IS DISTINCT FROM 'COMPLETED';
   CONTINUE;
  END IF;
  seller:=NULL;warehouse:=NULL;parent:=NULL;ref:=NULL;aggregate_kind:='queue';aggregate_ref:=gen_random_uuid();
  IF item->>'sourceId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' THEN ref:=(item->>'sourceId')::uuid; END IF;
  IF observed_kind IN ('NORMALIZE','ALLOCATE') AND ref IS NOT NULL THEN
   SELECT o.tenant_id,o.id INTO seller,parent FROM public.orders o WHERE o.id=ref AND o.tenant_id::text=item->>'tenantId';
   IF parent IS NOT NULL THEN aggregate_kind:='order';aggregate_ref:=parent; END IF;
  ELSIF observed_kind='DISPATCH' AND ref IS NOT NULL THEN
   SELECT p.tenant_id,p.warehouse_id INTO seller,warehouse FROM public.packing_records p WHERE p.id=ref AND p.tenant_id::text=item->>'tenantId';
   IF warehouse IS NOT NULL THEN aggregate_kind:='packing';aggregate_ref:=ref; END IF;
  ELSIF observed_kind='PICK_WAVE' AND ref IS NOT NULL THEN
   SELECT r.warehouse_id INTO warehouse FROM public.pick_wave_requests r WHERE r.id=ref;
   IF warehouse IS NOT NULL THEN aggregate_kind:='pick_wave_request';aggregate_ref:=ref; END IF;
  END IF;
  -- Preserve investigation identity and merge only the order's CURRENT phase.
  -- Retained failures from an earlier phase never overwrite current evidence.
  IF aggregate_kind='order' THEN
   UPDATE public.operational_exceptions e SET
    evidence_refs=e.evidence_refs||jsonb_build_object('queueKind',observed_kind,'queueState',state,'sourceDigest',fingerprint),
    version=e.version+1,updated_at=now()
   WHERE e.aggregate_type='order' AND e.aggregate_id=aggregate_ref AND e.tenant_id=seller AND e.status<>'RESOLVED'
   AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id=aggregate_ref AND o.tenant_id=seller AND o.hold_reason IS NULL
    AND ((observed_kind='NORMALIZE' AND o.status='RECEIVED') OR (observed_kind='ALLOCATE' AND o.status IN ('VALIDATED','BACKORDER')))
    AND NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id))
   AND (e.evidence_refs->>'queueKind' IS DISTINCT FROM observed_kind OR e.evidence_refs->>'queueState' IS DISTINCT FROM state);
  END IF;
  IF aggregate_kind<>'queue' AND EXISTS(SELECT 1 FROM public.operational_exceptions e WHERE e.aggregate_type=aggregate_kind AND e.aggregate_id=aggregate_ref AND e.status<>'RESOLVED') THEN CONTINUE; END IF;
  INSERT INTO public.operational_exceptions(id,tenant_id,warehouse_id,aggregate_type,aggregate_id,order_id,reason_code,status,correlation_id,evidence_refs,source_key,updated_at)
  VALUES(gen_random_uuid(),seller,warehouse,aggregate_kind,aggregate_ref,parent,'QUEUE.'||state,'OPEN',fingerprint,
   jsonb_build_object('source','QUEUE','queueKind',observed_kind,'queueState',state,'sourceDigest',fingerprint),'queue:'||fingerprint,now())
  ON CONFLICT(source_key) DO NOTHING;
  handled:=handled+1;
 END LOOP;
 RETURN handled;
END $$;
CREATE OR REPLACE FUNCTION orca_exception_business_resolved(exception_ref uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions;
BEGIN
 IF public.orca_exception_authorized(exception_ref,false) IS NOT TRUE THEN RETURN false; END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF lower(e.aggregate_type)='order' THEN
  RETURN EXISTS(SELECT 1 FROM public.orders o WHERE o.id=coalesce(e.order_id,e.aggregate_id) AND o.tenant_id=e.tenant_id
   AND o.status::text IN ('VALIDATED','BACKORDER','ALLOCATED','PICKING','PACKED','DISPATCHED','IN_TRANSIT','PARTIALLY_DELIVERED','DELIVERED','RETURNED','CANCELLED')
   AND (o.status='CANCELLED' OR (e.reason_code NOT LIKE 'ALLOCATION%' AND e.reason_code<>'PARCEL_LIMIT' AND coalesce(e.evidence_refs->>'queueKind','')<>'ALLOCATE')
    OR EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id)));
 ELSIF lower(e.aggregate_type) IN ('packing','shipment','package','fulfillment_order','dispatch') THEN
  RETURN EXISTS(SELECT 1 FROM public.fulfillment_orders f JOIN public.shipments s ON s.fulfillment_order_id=f.id
   WHERE ((lower(e.aggregate_type)='shipment' AND s.id=e.aggregate_id)
    OR (lower(e.aggregate_type) IN ('packing','package') AND s.packing_record_id=e.aggregate_id)
    OR (lower(e.aggregate_type) IN ('fulfillment_order','dispatch') AND f.id=e.aggregate_id))
   AND f.tenant_id=e.tenant_id AND s.active AND s.booking_state='CONFIRMED' AND s.label_url IS NOT NULL);
 ELSIF lower(e.aggregate_type)='pick_wave_request' THEN
  RETURN EXISTS(SELECT 1 FROM public.pick_wave_requests r WHERE r.id=e.aggregate_id AND r.status='COMPLETED' AND r.wave_id IS NOT NULL);
 ELSIF lower(e.aggregate_type)='queue' THEN
  RETURN e.evidence_refs->>'queueState'='COMPLETED';
 END IF;
 RETURN false;
END $$;
COMMIT;
