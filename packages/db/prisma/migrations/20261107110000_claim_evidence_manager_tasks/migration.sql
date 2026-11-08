BEGIN;
SET LOCAL lock_timeout='5s';

-- A completed post-sign scope check durably protects an intent shared by retries.
-- Never expose this internal marker in the Manager task projection.
ALTER TABLE public.claim_evidence ADD COLUMN presign_issued_at timestamptz;

-- A presign that fails after reserving an intent is audited separately from an
-- uploader cancellation. The same idempotency key may be retried after cleanup.
ALTER TABLE public.claim_evidence DROP CONSTRAINT claim_evidence_cancellation_audit;
ALTER TABLE public.claim_evidence ADD CONSTRAINT claim_evidence_cancellation_audit CHECK(
 cancellation_reason IS NULL OR (cancelled_at IS NOT NULL AND cancelled_by_scope IS NOT NULL AND cancelled_by_scope IN ('TENANT','PLATFORM')
 AND cancelled_by_actor_id IS NOT NULL AND cancellation_reason IN ('UPLOADER_CANCELLED','UPLOAD_INTENT_EXPIRED','PRESIGN_FAILED')));

-- Warehouse Manager receives only a task projection and evidence upload gateway.
-- The helper deliberately does not delegate to orca_claim_actor/photo_write: that
-- actor accepts broader roles and claim_evidence.* actions.
CREATE FUNCTION orca_claim_evidence_task_actor(warehouse_ref uuid,purpose text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
 selected uuid:=nullif(current_setting('app.warehouse',true),'')::uuid;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
 action text:=current_setting('app.orca_action',true);
 expected_action text:=CASE purpose WHEN 'LIST' THEN 'claim_evidence_task.read'
  WHEN 'PRESIGN' THEN 'claim_evidence_task.create' WHEN 'PREFLIGHT_PRESIGN' THEN 'claim_evidence_task.create'
   WHEN 'CHECK_UPLOAD' THEN 'claim_evidence_task.create'
  WHEN 'GET_UPLOAD' THEN 'claim_evidence_task.update' WHEN 'CONFIRM' THEN 'claim_evidence_task.update' END;
BEGIN
 IF session_user NOT IN ('app_user','orca_app') OR purpose NOT IN ('LIST','PRESIGN','PREFLIGHT_PRESIGN','CHECK_UPLOAD','GET_UPLOAD','CONFIRM')
  OR action IS DISTINCT FROM expected_action OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
  OR selected IS NULL OR warehouse_ref IS NULL OR selected IS DISTINCT FROM warehouse_ref OR actor IS NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
  OR nullif(current_setting('app.system_job',true),'') IS NOT NULL OR nullif(current_setting('app.job_id',true),'') IS NOT NULL
  OR coalesce(current_setting('app.is_platform_admin',true),'false')<>'false'
 THEN RETURN false; END IF;
 RETURN public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER'])
  AND EXISTS(SELECT 1 FROM public.platform_user_warehouses assignment
   WHERE assignment.platform_user_id=actor AND assignment.warehouse_id=warehouse_ref AND assignment.revoked_at IS NULL);
END $$;

-- Only the exact safe task fields are serialized; no claim JSON, notes, evidence,
-- customer/order data, money, or tenant identifier enters this read model.
CREATE FUNCTION orca_claim_evidence_task_list(warehouse_ref uuid,after_ref uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT public.orca_claim_evidence_task_actor(warehouse_ref,'LIST') THEN
  RAISE EXCEPTION 'CLAIM.FORBIDDEN' USING ERRCODE='42501';
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'claimId',task.claim_id,'fulfillmentOrderId',task.fulfillment_order_id,'sequenceNo',task.sequence_no,
  'incidentType',task.incident_type,'status',task.status,'version',task.version,'canSubmitEvidence',task.can_submit_evidence
 ) ORDER BY task.claim_id),'[]'::jsonb) INTO result
 FROM (
  SELECT c.id AS claim_id,f.id AS fulfillment_order_id,f.sequence_no,c.incident_type,c.status,c.version,
   (c.fulfillment_item_id IS NOT NULL AND fi.id IS NOT NULL AND c.status IN ('OPEN','INVESTIGATING')
    AND f.warehouse_id=warehouse_ref) AS can_submit_evidence
  FROM public.claims c
  JOIN public.fulfillment_orders f ON f.id=c.fulfillment_order_id AND f.tenant_id=c.tenant_id
  JOIN public.fulfillment_order_items fi ON fi.id=c.fulfillment_item_id AND fi.tenant_id=c.tenant_id
   AND fi.fulfillment_order_id=f.id AND fi.warehouse_id=f.warehouse_id
  WHERE f.warehouse_id=warehouse_ref AND c.fulfillment_item_id IS NOT NULL
   AND c.incident_type IN ('LOST','DAMAGED') AND c.status IN ('OPEN','INVESTIGATING')
   AND (after_ref IS NULL OR c.id>after_ref)
  ORDER BY c.id LIMIT 51
 ) task;
 RETURN result;
END $$;

-- Preflight is a strictly read-only scope/data check before consuming a rate
-- limit token. STABLE prevents writes and it deliberately takes no row lock.
CREATE FUNCTION orca_claim_evidence_task_presign_preflight(
 warehouse_ref uuid,claim_ref uuid,evidence_ref uuid,request jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.claims%ROWTYPE; e public.claim_evidence%ROWTYPE;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF claim_ref IS NULL OR evidence_ref IS NULL OR request IS NULL
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'claim_evidence_task.create' THEN
  RAISE EXCEPTION 'CLAIM.FORBIDDEN' USING ERRCODE='42501';
 END IF;
 IF NOT public.orca_claim_evidence_task_actor(warehouse_ref,'PREFLIGHT_PRESIGN') THEN
  RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501';
 END IF;
 SELECT claim_row.* INTO c
  FROM public.claims AS claim_row
  JOIN public.fulfillment_orders AS fulfillment
   ON fulfillment.id=claim_row.fulfillment_order_id AND fulfillment.tenant_id=claim_row.tenant_id
  JOIN public.fulfillment_order_items AS fulfillment_item
   ON fulfillment_item.id=claim_row.fulfillment_item_id AND fulfillment_item.tenant_id=claim_row.tenant_id
   AND fulfillment_item.fulfillment_order_id=fulfillment.id AND fulfillment_item.warehouse_id=fulfillment.warehouse_id
  WHERE claim_row.id=claim_ref AND fulfillment.warehouse_id=warehouse_ref;
 IF c.id IS NULL THEN RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501'; END IF;
 IF c.fulfillment_item_id IS NULL OR c.incident_type NOT IN ('LOST','DAMAGED') THEN
  RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501';
 END IF;
 IF c.status NOT IN ('OPEN','INVESTIGATING') THEN RAISE EXCEPTION 'CLAIM.CLOSED' USING ERRCODE='23514'; END IF;
 IF coalesce(request->>'expectedVersion','') !~ '^[1-9][0-9]{0,9}$'
  OR (request->>'expectedVersion')::numeric<>c.version THEN
  RAISE EXCEPTION 'CLAIM.STALE_VERSION' USING ERRCODE='23514';
 END IF;
 IF coalesce(request->>'sha256','') !~ '^[0-9a-f]{64}$'
  OR coalesce(request->>'contentType','') NOT IN ('image/jpeg','image/png','image/webp')
  OR coalesce(request->>'fileSizeBytes','') !~ '^[0-9]{1,7}$'
  OR (request->>'fileSizeBytes')::integer NOT BETWEEN 12 AND 5242880 THEN
  RAISE EXCEPTION 'CLAIM.EVIDENCE_INVALID' USING ERRCODE='22023';
 END IF;
 SELECT * INTO e FROM public.claim_evidence
  WHERE id=evidence_ref AND tenant_id=c.tenant_id AND claim_id=c.id;
 IF e.id IS NOT NULL AND (e.uploader_scope::text<>'PLATFORM' OR e.uploader_id<>actor) THEN
  RAISE EXCEPTION 'CLAIM.EVIDENCE_NOT_FOUND' USING ERRCODE='42501';
 END IF;
 IF e.id IS NOT NULL AND e.cancelled_at IS NOT NULL THEN
  IF e.cancellation_reason='UPLOAD_INTENT_EXPIRED' THEN
   RAISE EXCEPTION 'CLAIM.EVIDENCE_EXPIRED' USING ERRCODE='23514';
  ELSIF e.cancellation_reason<>'PRESIGN_FAILED' THEN
   RAISE EXCEPTION 'CLAIM.EVIDENCE_NOT_FOUND' USING ERRCODE='42501';
  END IF;
 END IF;
 IF e.id IS NOT NULL AND e.verified_at IS NOT NULL THEN
  RAISE EXCEPTION 'CLAIM.EVIDENCE_FROZEN' USING ERRCODE='23514';
 END IF;
 IF e.id IS NOT NULL AND e.cancelled_at IS NULL AND e.created_at<=now()-interval '30 minutes' THEN
  RAISE EXCEPTION 'CLAIM.EVIDENCE_EXPIRED' USING ERRCODE='23514';
 END IF;
 IF e.id IS NOT NULL AND (e.sha256<>request->>'sha256' OR e.content_type<>request->>'contentType'
  OR e.file_size_bytes<>(request->>'fileSizeBytes')::integer) THEN
  RAISE EXCEPTION 'CLAIM.IDEMPOTENCY_CONFLICT' USING ERRCODE='23505';
 END IF;
 IF NOT public.orca_claim_evidence_task_actor(warehouse_ref,'PREFLIGHT_PRESIGN') THEN
  RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501';
 END IF;
 RETURN jsonb_build_object('tenantId',c.tenant_id);
END $$;

-- Storage I/O is bracketed by this gateway. Every call, including CHECK_UPLOAD
-- and an idempotent confirm replay, rechecks the live Manager assignment, exact
-- selected warehouse, claim/item/fulfillment link and active claim status.
CREATE FUNCTION orca_claim_evidence_task_operation(kind text,warehouse_ref uuid,claim_ref uuid,evidence_ref uuid,request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.claims%ROWTYPE; f public.fulfillment_orders%ROWTYPE; fi public.fulfillment_order_items%ROWTYPE;
 e public.claim_evidence%ROWTYPE; actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
 intent_created boolean:=false;
  expected_action text:=CASE WHEN kind IN ('PRESIGN','CHECK_UPLOAD') THEN 'claim_evidence_task.create'
  WHEN kind IN ('GET_UPLOAD','CONFIRM') THEN 'claim_evidence_task.update' END;
 result jsonb;
BEGIN
 IF coalesce(kind,'') NOT IN ('PRESIGN','CHECK_UPLOAD','GET_UPLOAD','CONFIRM') OR claim_ref IS NULL OR evidence_ref IS NULL
  OR current_setting('app.orca_action',true) IS DISTINCT FROM expected_action
 THEN RAISE EXCEPTION 'CLAIM.FORBIDDEN' USING ERRCODE='42501'; END IF;
 -- Reject an unassigned actor before acquiring a claim-row lock. This avoids
  -- letting unauthorized requests contend on a claim ID they already know.
  IF NOT public.orca_claim_evidence_task_actor(warehouse_ref,kind) THEN
   RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501';
  END IF;
  SELECT claim_row.* INTO c
   FROM public.claims AS claim_row
   JOIN public.fulfillment_orders AS fulfillment
    ON fulfillment.id=claim_row.fulfillment_order_id
    AND fulfillment.tenant_id=claim_row.tenant_id
   JOIN public.fulfillment_order_items AS fulfillment_item
    ON fulfillment_item.id=claim_row.fulfillment_item_id
    AND fulfillment_item.tenant_id=claim_row.tenant_id
    AND fulfillment_item.fulfillment_order_id=fulfillment.id
    AND fulfillment_item.warehouse_id=fulfillment.warehouse_id
   WHERE claim_row.id=claim_ref AND fulfillment.warehouse_id=warehouse_ref
   FOR UPDATE OF claim_row;
 IF c.id IS NULL THEN RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501'; END IF;
 SELECT * INTO f FROM public.fulfillment_orders WHERE id=c.fulfillment_order_id AND tenant_id=c.tenant_id AND warehouse_id=warehouse_ref;
 SELECT * INTO fi FROM public.fulfillment_order_items WHERE id=c.fulfillment_item_id AND tenant_id=c.tenant_id
  AND fulfillment_order_id=c.fulfillment_order_id AND warehouse_id=f.warehouse_id;
 IF f.id IS NULL OR fi.id IS NULL OR NOT public.orca_claim_evidence_task_actor(warehouse_ref,kind) THEN
  RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501';
 END IF;
 IF c.fulfillment_item_id IS NULL OR c.incident_type NOT IN ('LOST','DAMAGED') THEN
  RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501';
 END IF;
 IF c.status NOT IN ('OPEN','INVESTIGATING') THEN RAISE EXCEPTION 'CLAIM.CLOSED' USING ERRCODE='23514'; END IF;
 SELECT * INTO e FROM public.claim_evidence WHERE id=evidence_ref AND tenant_id=c.tenant_id AND claim_id=c.id;
 IF e.id IS NOT NULL AND (e.uploader_scope::text<>'PLATFORM' OR e.uploader_id<>actor) THEN
  RAISE EXCEPTION 'CLAIM.EVIDENCE_NOT_FOUND' USING ERRCODE='42501';
 END IF;
 IF e.id IS NOT NULL AND e.cancelled_at IS NOT NULL THEN
  IF e.cancellation_reason='UPLOAD_INTENT_EXPIRED' THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_EXPIRED' USING ERRCODE='23514';
  ELSIF kind<>'PRESIGN' OR e.cancellation_reason<>'PRESIGN_FAILED' THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_NOT_FOUND' USING ERRCODE='42501'; END IF;
 END IF;
 IF e.id IS NOT NULL AND e.cancelled_at IS NULL AND e.verified_at IS NULL AND e.created_at<=now()-interval '30 minutes' THEN
  RAISE EXCEPTION 'CLAIM.EVIDENCE_EXPIRED' USING ERRCODE='23514';
 END IF;

 IF coalesce(request->>'expectedVersion','') !~ '^[1-9][0-9]{0,9}$' THEN
  RAISE EXCEPTION 'CLAIM.STALE_VERSION' USING ERRCODE='23514';
 END IF;
 IF e.verified_at IS NOT NULL AND kind IN ('GET_UPLOAD','CONFIRM') THEN
  -- A lost response may be replayed with its original version. It is safe only
  -- for the same immutable object and while this claim remains open and scoped.
  IF (request->>'expectedVersion')::numeric>c.version THEN RAISE EXCEPTION 'CLAIM.STALE_VERSION' USING ERRCODE='23514'; END IF;
 ELSIF (request->>'expectedVersion')::numeric<>c.version THEN
  RAISE EXCEPTION 'CLAIM.STALE_VERSION' USING ERRCODE='23514';
 END IF;

 IF kind IN ('PRESIGN','CHECK_UPLOAD') THEN
  IF coalesce(request->>'sha256','') !~ '^[0-9a-f]{64}$'
   OR coalesce(request->>'contentType','') NOT IN ('image/jpeg','image/png','image/webp')
   OR coalesce(request->>'fileSizeBytes','') !~ '^[0-9]{1,7}$'
   OR (request->>'fileSizeBytes')::integer NOT BETWEEN 12 AND 5242880 THEN
   RAISE EXCEPTION 'CLAIM.EVIDENCE_INVALID' USING ERRCODE='22023';
  END IF;
  IF e.id IS NOT NULL AND (e.sha256<>request->>'sha256' OR e.content_type<>request->>'contentType'
   OR e.file_size_bytes<>(request->>'fileSizeBytes')::integer) THEN
   RAISE EXCEPTION 'CLAIM.IDEMPOTENCY_CONFLICT' USING ERRCODE='23505';
  END IF;
 END IF;

 IF kind='PRESIGN' THEN
  IF e.id IS NOT NULL AND e.cancelled_at IS NULL THEN
   IF e.verified_at IS NOT NULL THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_FROZEN' USING ERRCODE='23514'; END IF;
  ELSE
   UPDATE public.claim_evidence SET cancelled_at=now(),cancellation_reason='UPLOAD_INTENT_EXPIRED',
    cancelled_by_scope='PLATFORM',cancelled_by_actor_id=actor
    WHERE claim_id=c.id AND tenant_id=c.tenant_id AND verified_at IS NULL AND cancelled_at IS NULL
     AND created_at<=now()-interval '30 minutes';
   IF (SELECT count(*) FROM public.claim_evidence WHERE claim_id=c.id AND tenant_id=c.tenant_id AND cancelled_at IS NULL)>=10 THEN
    RAISE EXCEPTION 'CLAIM.EVIDENCE_LIMIT' USING ERRCODE='23514';
   END IF;
   IF e.id IS NOT NULL THEN UPDATE public.claim_evidence SET cancelled_at=NULL,cancellation_reason=NULL,cancelled_by_scope=NULL,cancelled_by_actor_id=NULL,presign_issued_at=NULL,created_at=now() WHERE id=e.id AND tenant_id=c.tenant_id AND claim_id=c.id AND verified_at IS NULL AND uploader_scope='PLATFORM' AND uploader_id=actor RETURNING * INTO e; intent_created:=true; ELSE INSERT INTO public.claim_evidence(id,tenant_id,claim_id,uploader_scope,uploader_id,object_key,content_type,file_size_bytes,sha256)
   VALUES(evidence_ref,c.tenant_id,c.id,'PLATFORM',actor,
    'tenant/'||c.tenant_id::text||'/claims/'||c.id::text||'/evidence/'||evidence_ref::text||'/'||(request->>'sha256'),
    request->>'contentType',(request->>'fileSizeBytes')::integer,request->>'sha256') RETURNING * INTO e; intent_created:=true; END IF;
  END IF;
 ELSIF e.id IS NULL THEN
  RAISE EXCEPTION 'CLAIM.EVIDENCE_NOT_FOUND' USING ERRCODE='42501';
 ELSIF kind='CHECK_UPLOAD' THEN
   -- Serialize publication against cleanup on the evidence row. If cleanup won,
   -- no URL is released; if issuance won, cleanup cannot cancel this generation.
   UPDATE public.claim_evidence SET presign_issued_at=coalesce(presign_issued_at,clock_timestamp())
    WHERE id=e.id AND tenant_id=c.tenant_id AND claim_id=c.id
     AND cancelled_at IS NULL AND verified_at IS NULL AND created_at=e.created_at
    RETURNING * INTO e;
   IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_NOT_FOUND' USING ERRCODE='42501'; END IF;
 ELSIF kind='CONFIRM' AND e.verified_at IS NULL THEN
  UPDATE public.claim_evidence SET verified_at=now() WHERE id=e.id RETURNING * INTO e;
  UPDATE public.claims SET investigation_completed_at=NULL,version=version+1,updated_at=now()
   WHERE id=c.id RETURNING * INTO c;
 END IF;

 SELECT jsonb_build_object('tenantId',c.tenant_id,'id',e.id,'objectKey',e.object_key,'contentType',e.content_type,
  'fileSizeBytes',e.file_size_bytes,'sha256',e.sha256,'verifiedAt',e.verified_at,'version',c.version,'intentCreated',intent_created,'createdAt',e.created_at) INTO result;
 RETURN result;
END $$;

-- Cleanup is deliberately narrower than the normal scoped operation so it still runs after a signer error or assignment revocation.
CREATE FUNCTION orca_claim_evidence_task_cancel_presign(claim_ref uuid,evidence_ref uuid,tenant_ref uuid,created_ref timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ DECLARE
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF session_user NOT IN ('app_user','orca_app') OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'claim_evidence_task.create' OR actor IS NULL
  OR claim_ref IS NULL OR evidence_ref IS NULL OR tenant_ref IS NULL OR created_ref IS NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
  OR nullif(current_setting('app.system_job',true),'') IS NOT NULL OR nullif(current_setting('app.job_id',true),'') IS NOT NULL
 THEN RAISE EXCEPTION 'CLAIM.FORBIDDEN' USING ERRCODE='42501'; END IF;
 UPDATE public.claim_evidence SET cancelled_at=now(),cancellation_reason='PRESIGN_FAILED',
  cancelled_by_scope='PLATFORM',cancelled_by_actor_id=actor
  WHERE id=evidence_ref AND claim_id=claim_ref AND tenant_id=tenant_ref AND uploader_scope='PLATFORM'
   AND uploader_id=actor AND verified_at IS NULL AND cancelled_at IS NULL AND created_at=created_ref AND presign_issued_at IS NULL;
 RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION orca_claim_evidence_task_actor(uuid,text),
 orca_claim_evidence_task_list(uuid,uuid),
 orca_claim_evidence_task_operation(text,uuid,uuid,uuid,jsonb),orca_claim_evidence_task_presign_preflight(uuid,uuid,uuid,jsonb),orca_claim_evidence_task_cancel_presign(uuid,uuid,uuid,timestamptz) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_claim_evidence_task_list(uuid,uuid),public.orca_claim_evidence_task_operation(text,uuid,uuid,uuid,jsonb),public.orca_claim_evidence_task_presign_preflight(uuid,uuid,uuid,jsonb),public.orca_claim_evidence_task_cancel_presign(uuid,uuid,uuid,timestamptz) TO %I',principal);
  END IF;
 END LOOP;
END $$;

COMMIT;
