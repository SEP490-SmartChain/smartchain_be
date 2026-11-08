BEGIN;
SET LOCAL lock_timeout='3s';

CREATE OR REPLACE FUNCTION orca_order_exception_can_retry(exception_ref uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions; o public.orders; attempt public.exception_operations; phase text;
BEGIN
 IF public.orca_exception_authorized(exception_ref,false) IS NOT TRUE THEN RETURN false; END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF lower(e.aggregate_type)<>'order' OR e.status='RESOLVED' THEN RETURN false; END IF;
 SELECT * INTO o FROM public.orders WHERE id=coalesce(e.order_id,e.aggregate_id) AND tenant_id=e.tenant_id;
 IF o.id IS NULL OR NOT EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=o.tenant_id AND t.status='ACTIVE' AND t.deleted_at IS NULL)
 OR EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id) THEN RETURN false; END IF;
 -- A queued command consumes the previous failure. Only a terminal observation
 -- for that exact ops job unlocks the same phase; another phase has its own gate.
 phase:=CASE WHEN o.status IN ('FAILED','RECEIVED') THEN 'NORMALIZE' ELSE 'ALLOCATE' END;
 SELECT * INTO attempt FROM public.exception_operations WHERE exception_id=e.id AND kind='RETRY'
 ORDER BY (result->>'version')::integer DESC LIMIT 1;
 IF attempt.operation_id IS NOT NULL AND attempt.retry_job->>'kind'=phase
 AND (e.evidence_refs->>'retryOperationId' IS DISTINCT FROM attempt.operation_id::text
 OR coalesce(e.evidence_refs->>'retryOutcome','') NOT IN ('FAILED','DLQ','COMPLETED')) THEN RETURN false; END IF;
 RETURN coalesce(
 (o.status='FAILED' AND (o.hold_reason IS NULL OR o.hold_reason='VALIDATION_FAILED'))
 OR (o.status='MANUAL_REVIEW' AND (o.hold_reason IS NULL OR o.hold_reason LIKE 'ALLOCATION%' OR o.hold_reason='PARCEL_LIMIT'))
 OR (o.status='RECEIVED' AND o.hold_reason IS NULL AND e.evidence_refs->>'queueKind'='NORMALIZE' AND e.evidence_refs->>'queueState' IN ('FAILED','DLQ'))
 OR (o.status::text IN ('VALIDATED','BACKORDER') AND o.hold_reason IS NULL AND e.evidence_refs->>'queueKind'='ALLOCATE' AND e.evidence_refs->>'queueState' IN ('FAILED','DLQ')),false);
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
 IF public.orca_order_exception_can_retry(exception_ref) IS NOT TRUE THEN RETURN jsonb_build_object('error','SOURCE_STATE_CHANGED'); END IF;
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
DECLARE item jsonb; fingerprint text; observed_kind text; state text; ref uuid; seller uuid; warehouse uuid;
 aggregate_kind text; aggregate_ref uuid; parent uuid; handled integer:=0; e public.operational_exceptions;
 o public.orders; attempt public.exception_operations; expected text; is_attempt boolean;
 evidence jsonb; finished_at timestamptz; retry_finished_at timestamptz; current_phase boolean;
BEGIN
 IF public.orca_operations_worker('exception_collect','exception.create') IS NOT TRUE THEN RAISE EXCEPTION 'Invalid operations collector' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(events) IS DISTINCT FROM 'array' OR jsonb_array_length(events)>500 THEN RAISE EXCEPTION 'Invalid collection batch' USING ERRCODE='22023'; END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(events) LOOP
  fingerprint:=item->>'fingerprint'; observed_kind:=item->>'kind'; state:=item->>'state';
  IF fingerprint IS NULL OR fingerprint !~ '^[0-9a-f]{64}$' OR observed_kind IS NULL OR observed_kind NOT IN ('NORMALIZE','ALLOCATE','DISPATCH','PICK_WAVE','OTHER')
   OR state IS NULL OR state NOT IN ('FAILED','DLQ','COMPLETED') THEN RAISE EXCEPTION 'Invalid sanitized job metadata' USING ERRCODE='22023'; END IF;
  finished_at:=NULL;
  IF item->>'finishedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$' THEN
   finished_at:=(item->>'finishedAt')::timestamptz;
   IF finished_at>clock_timestamp()+interval '5 minutes' THEN finished_at:=NULL; END IF;
  END IF;
  IF state='COMPLETED' THEN
   UPDATE public.operational_exceptions SET evidence_refs=evidence_refs||jsonb_build_object('queueState','COMPLETED'),version=version+1,updated_at=now()
    WHERE aggregate_type='queue' AND source_key='queue:'||fingerprint AND evidence_refs->>'queueState' IS DISTINCT FROM 'COMPLETED';
  END IF;
  seller:=NULL; warehouse:=NULL; parent:=NULL; ref:=NULL; aggregate_kind:='queue'; aggregate_ref:=gen_random_uuid();
  IF item->>'sourceId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' THEN ref:=(item->>'sourceId')::uuid; END IF;
  IF observed_kind IN ('NORMALIZE','ALLOCATE') AND ref IS NOT NULL THEN
   SELECT ord.tenant_id,ord.id INTO seller,parent FROM public.orders ord WHERE ord.id=ref AND ord.tenant_id::text=item->>'tenantId';
   IF parent IS NOT NULL THEN aggregate_kind:='order'; aggregate_ref:=parent; END IF;
  ELSIF observed_kind='DISPATCH' AND ref IS NOT NULL THEN
   SELECT p.tenant_id,p.warehouse_id INTO seller,warehouse FROM public.packing_records p WHERE p.id=ref AND p.tenant_id::text=item->>'tenantId';
   IF warehouse IS NOT NULL THEN aggregate_kind:='packing'; aggregate_ref:=ref; END IF;
  ELSIF observed_kind='PICK_WAVE' AND ref IS NOT NULL THEN
   SELECT r.warehouse_id INTO warehouse FROM public.pick_wave_requests r WHERE r.id=ref;
   IF warehouse IS NOT NULL THEN aggregate_kind:='pick_wave_request'; aggregate_ref:=ref; END IF;
  END IF;
  IF aggregate_kind='order' THEN
   FOR e IN SELECT * FROM public.operational_exceptions WHERE aggregate_type='order' AND aggregate_id=aggregate_ref
    AND tenant_id=seller AND status<>'RESOLVED' FOR UPDATE LOOP
    SELECT * INTO o FROM public.orders WHERE id=aggregate_ref AND tenant_id=seller;
    SELECT * INTO attempt FROM public.exception_operations WHERE exception_id=e.id AND kind='RETRY'
     ORDER BY (result->>'version')::integer DESC LIMIT 1;
    expected:=NULL;
    IF attempt.operation_id IS NOT NULL AND attempt.retry_job->>'kind'=observed_kind THEN
     expected:=encode(sha256(convert_to('["'||CASE observed_kind WHEN 'NORMALIZE' THEN 'q.order.normalize' ELSE 'q.order.allocate' END
      ||'","ops-'||attempt.operation_id::text||'"]','UTF8')),'hex');
    END IF;
    is_attempt:=coalesce(fingerprint=expected,false);
    evidence:=e.evidence_refs;
    -- Completion is monotonic: an old retained failure cannot undo this attempt.
    IF is_attempt AND NOT coalesce((evidence->>'retryOperationId'=attempt.operation_id::text AND evidence->>'retryOutcome'='COMPLETED' AND state<>'COMPLETED'),false) THEN
     IF evidence->>'retryOperationId' IS DISTINCT FROM attempt.operation_id::text THEN evidence:=evidence-'retryFinishedAt'; END IF;
     evidence:=evidence||jsonb_build_object('retryOperationId',attempt.operation_id,'retryOutcome',state);
     IF finished_at IS NOT NULL THEN
      evidence:=evidence||jsonb_build_object('retryFinishedAt',greatest(finished_at,(evidence->>'retryFinishedAt')::timestamptz));
     END IF;
    END IF;
    -- Compare observations from the queue clock to the retry's terminal observation,
    -- rather than mistaking a job that failed during recovery for a newer failure.
    retry_finished_at:=coalesce((evidence->>'retryFinishedAt')::timestamptz,attempt.created_at);
    current_phase:=o.hold_reason IS NULL AND ((observed_kind='NORMALIZE' AND o.status='RECEIVED')
     OR (observed_kind='ALLOCATE' AND o.status IN ('VALIDATED','BACKORDER')))
     AND NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id);
    IF current_phase AND state='COMPLETED' AND is_attempt THEN
     IF e.evidence_refs->>'queueKind'=observed_kind AND (e.evidence_refs->>'sourceDigest'=fingerprint
      OR e.evidence_refs->>'queueFinishedAt' IS NULL OR (e.evidence_refs->>'queueFinishedAt')::timestamptz<=retry_finished_at) THEN
      evidence:=evidence||jsonb_build_object('queueState','COMPLETED','sourceDigest',fingerprint,'queueFinishedAt',
       coalesce(finished_at,CASE WHEN e.evidence_refs->>'sourceDigest'=fingerprint THEN (e.evidence_refs->>'queueFinishedAt')::timestamptz END));
     END IF;
    ELSIF current_phase AND state IN ('FAILED','DLQ') THEN
     IF expected IS NULL OR (is_attempt AND NOT coalesce((e.evidence_refs->>'retryOperationId'=attempt.operation_id::text AND e.evidence_refs->>'retryOutcome'='COMPLETED'),false))
      OR (NOT is_attempt AND e.evidence_refs->>'retryOperationId'=attempt.operation_id::text
       AND e.evidence_refs->>'retryOutcome'='COMPLETED' AND finished_at>retry_finished_at) THEN
      evidence:=evidence||jsonb_build_object('queueKind',observed_kind,'queueState',state,'sourceDigest',fingerprint,'queueFinishedAt',finished_at);
     END IF;
    END IF;
    IF evidence IS DISTINCT FROM e.evidence_refs THEN
     UPDATE public.operational_exceptions SET evidence_refs=evidence,version=version+1,updated_at=now() WHERE id=e.id;
    END IF;
   END LOOP;
  END IF;
  IF state='COMPLETED' THEN CONTINUE; END IF;
  IF aggregate_kind<>'queue' AND EXISTS(SELECT 1 FROM public.operational_exceptions ex WHERE ex.aggregate_type=aggregate_kind AND ex.aggregate_id=aggregate_ref AND ex.status<>'RESOLVED') THEN CONTINUE; END IF;
  INSERT INTO public.operational_exceptions(id,tenant_id,warehouse_id,aggregate_type,aggregate_id,order_id,reason_code,status,correlation_id,evidence_refs,source_key,updated_at)
  VALUES(gen_random_uuid(),seller,warehouse,aggregate_kind,aggregate_ref,parent,'QUEUE.'||state,'OPEN',fingerprint,
   jsonb_build_object('source','QUEUE','queueKind',observed_kind,'queueState',state,'sourceDigest',fingerprint,'queueFinishedAt',finished_at),'queue:'||fingerprint,now())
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
   WHERE ((lower(e.aggregate_type)='shipment' AND (s.id=e.aggregate_id OR EXISTS(
     SELECT 1 FROM public.shipments original WHERE original.id=e.aggregate_id AND original.tenant_id=e.tenant_id
     AND original.fulfillment_order_id=s.fulfillment_order_id AND original.warehouse_id=s.warehouse_id
     AND original.packing_record_id=s.packing_record_id AND original.direction=s.direction
     AND original.return_order_id IS NOT DISTINCT FROM s.return_order_id
     AND original.booking_ref=s.booking_ref AND nullif(original.booking_ref,'') IS NOT NULL
     AND original.dispatch_snapshot IS NOT NULL AND original.dispatch_snapshot=s.dispatch_snapshot
     AND original.candidate_index<s.candidate_index AND NOT original.active AND original.booking_state='FAILED'
     AND original.cancelled_at IS NULL
     AND NOT EXISTS(SELECT 1 FROM public.dispatch_attempts a WHERE a.tenant_id=original.tenant_id
      AND a.warehouse_id=original.warehouse_id AND a.carrier_account_id IS NOT DISTINCT FROM original.carrier_account_id
      AND a.booking_ref=original.booking_ref AND a.booking_state IN ('UNKNOWN','REQUESTED','CANCEL_REQUESTED','CANCEL_UNKNOWN')))))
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
