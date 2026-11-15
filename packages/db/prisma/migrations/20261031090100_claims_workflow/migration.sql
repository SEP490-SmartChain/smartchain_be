BEGIN;
SET LOCAL lock_timeout='5s';

ALTER TABLE claims ADD CONSTRAINT claim_workflow_shape CHECK (
 fulfillment_item_id IS NULL OR
 (contract_id IS NOT NULL AND incident_type IN ('LOST','DAMAGED')
 AND length(description) BETWEEN 5 AND 2000 AND version>0
 AND declared_cost_source IN ('ORDER_SNAPSHOT','SELLER_DECLARED','OPS_DECLARED')
 AND ((created_by_seller_user_id IS NOT NULL)::int+(created_by_platform_user_id IS NOT NULL)::int)=1));
ALTER TABLE claim_evidence ADD CONSTRAINT claim_evidence_shape CHECK (
 uploader_scope IN ('TENANT','PLATFORM') AND content_type IN ('image/jpeg','image/png','image/webp')
 AND file_size_bytes BETWEEN 12 AND 5242880 AND sha256 ~ '^[0-9a-f]{64}$'
 AND NOT (verified_at IS NOT NULL AND cancelled_at IS NOT NULL));
ALTER TABLE claim_commands ADD CONSTRAINT claim_command_shape CHECK (
 actor_scope IN ('TENANT','PLATFORM') AND kind IN ('OPEN','INVESTIGATE','APPROVE','REJECT')
 AND request_hash ~ '^[0-9a-f]{64}$' AND length(note) BETWEEN 5 AND 2000);
CREATE INDEX claims_item_quantity_idx ON claims(tenant_id,fulfillment_item_id) WHERE status<>'REJECTED';

-- Authoritative live role checks, including exact warehouse selection for Ops.
CREATE FUNCTION orca_claim_actor(seller uuid,warehouse uuid,purpose text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a text:=current_setting('app.orca_action',true); scope text:=current_setting('app.actor_scope',true);
 selected uuid:=nullif(current_setting('app.warehouse',true),'')::uuid;
BEGIN
 IF session_user NOT IN ('app_user','orca_app') OR seller IS NULL OR warehouse IS NULL
 OR nullif(current_setting('app.system_job',true),'') IS NOT NULL
 OR nullif(current_setting('app.job_id',true),'') IS NOT NULL
 OR (selected IS NOT NULL AND selected<>warehouse)
 OR coalesce(purpose,'') NOT IN ('read','source','create','photo_read','photo_write','investigate','decide')
 OR coalesce(a,'') NOT IN ('claim.read','claim.create','claim_options.read','claim_investigation.update','claim_decision.update',
 'claim_evidence.read','claim_evidence.create','claim_evidence.update','claim_evidence.delete') THEN RETURN false; END IF;
 IF scope='TENANT' THEN
  RETURN nullif(current_setting('app.platform_user',true),'') IS NULL
   AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
   AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
   AND purpose IN ('read','source','create','photo_read','photo_write');
 ELSIF scope='PLATFORM' THEN
  IF nullif(current_setting('app.seller_user',true),'') IS NOT NULL
   OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL THEN RETURN false; END IF;
  IF purpose IN ('read','photo_read') AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN','ORCA_ACCOUNTANT']) THEN RETURN true; END IF;
  IF purpose='decide' THEN RETURN public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']); END IF;
  RETURN purpose IN ('read','source','create','photo_read','photo_write','investigate')
   AND selected IS NOT NULL AND selected=warehouse AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER'])
   AND EXISTS(SELECT 1 FROM public.platform_user_warehouses assignment
    WHERE assignment.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
    AND assignment.warehouse_id=warehouse AND assignment.revoked_at IS NULL);
 END IF;
 RETURN false;
END $$;

CREATE FUNCTION orca_claim_visible(claim_ref uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.claims c JOIN public.fulfillment_orders f
 ON f.id=c.fulfillment_order_id AND f.tenant_id=c.tenant_id
 WHERE c.id=claim_ref AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'read'))
$$;

CREATE FUNCTION orca_claim_json(claim_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',c.id,'tenantId',c.tenant_id,'warehouseId',f.warehouse_id,'warehouseName',w.name,
 'fulfillmentOrderId',f.id,'fulfillmentItemId',c.fulfillment_item_id,'orderReference',o.external_order_code,
 'sequenceNo',f.sequence_no,'sku',coalesce(oi.sku_snapshot,product.sku),'productName',coalesce(oi.product_name_snapshot,product.name),
 'returnOrderId',c.return_order_id,'incidentType',c.incident_type,'description',c.description,
 'status',c.status,'responsibility',c.responsibility,'version',c.version,'affectedQty',c.affected_qty,
 'declaredCostVnd',c.declared_cost_snapshot_vnd::text,'declaredCostSource',c.declared_cost_source,
 'contractId',c.contract_id,'contractCapVnd',c.contract_cap_snapshot_vnd::text,'maximumCreditVnd',least(c.affected_qty*c.declared_cost_snapshot_vnd,c.contract_cap_snapshot_vnd)::text,
 'approvedAmountVnd',c.approved_amount_vnd::text,'investigationNote',c.investigation_note,
 'investigationCompletedAt',c.investigation_completed_at,'decisionNote',c.decision_note,
 'carrierDisputeId',c.carrier_dispute_id,'carrierDisputeStatus',d.status,
 'creditState',CASE WHEN c.status='CREDITED' THEN 'POSTED' WHEN c.status='APPROVED' AND c.approved_amount_vnd=0 THEN 'NOT_DUE'
 WHEN c.status='APPROVED' THEN 'PENDING' ELSE 'NOT_APPROVED' END,
 'createdAt',c.created_at,'updatedAt',c.updated_at,
 'canAddEvidence',c.fulfillment_item_id IS NOT NULL AND c.status IN ('OPEN','INVESTIGATING') AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'photo_write'),
 'canInvestigate',c.fulfillment_item_id IS NOT NULL AND c.status IN ('OPEN','INVESTIGATING') AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'investigate'),
 'canDecide',c.fulfillment_item_id IS NOT NULL AND c.status IN ('OPEN','INVESTIGATING') AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'decide'),
 'evidence',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'contentType',e.content_type,'fileSizeBytes',e.file_size_bytes,
 'sha256',e.sha256,'verifiedAt',e.verified_at,'createdAt',e.created_at,
 'canConfirm',e.verified_at IS NULL AND c.status IN ('OPEN','INVESTIGATING') AND e.uploader_scope::text=current_setting('app.actor_scope',true)
 AND e.uploader_id=coalesce(nullif(current_setting('app.seller_user',true),'')::uuid,nullif(current_setting('app.platform_user',true),'')::uuid)
 AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'photo_write')) ORDER BY e.created_at,e.id)
 FROM public.claim_evidence e WHERE e.tenant_id=c.tenant_id AND e.claim_id=c.id AND e.cancelled_at IS NULL
 AND (e.verified_at IS NOT NULL OR (e.uploader_scope::text=current_setting('app.actor_scope',true)
 AND e.uploader_id=coalesce(nullif(current_setting('app.seller_user',true),'')::uuid,nullif(current_setting('app.platform_user',true),'')::uuid)))),'[]'::jsonb),
 'history',coalesce((SELECT jsonb_agg(jsonb_build_object('operationId',j.id,'kind',j.kind,'actorScope',j.actor_scope,'note',j.note,'createdAt',j.created_at) ORDER BY j.created_at,j.id)
 FROM (SELECT * FROM public.claim_commands audit WHERE audit.claim_id=c.id AND audit.tenant_id=c.tenant_id ORDER BY audit.created_at DESC,audit.id DESC LIMIT 50) j),'[]'::jsonb))
 FROM public.claims c JOIN public.fulfillment_orders f ON f.id=c.fulfillment_order_id AND f.tenant_id=c.tenant_id
 JOIN public.orders o ON o.id=f.parent_order_id AND o.tenant_id=f.tenant_id JOIN public.warehouses w ON w.id=f.warehouse_id
 LEFT JOIN public.fulfillment_order_items fi ON fi.id=c.fulfillment_item_id AND fi.tenant_id=c.tenant_id
 LEFT JOIN public.order_items oi ON oi.id=fi.parent_order_item_id AND oi.tenant_id=fi.tenant_id
 LEFT JOIN public.products product ON product.id=fi.product_id AND product.tenant_id=fi.tenant_id
 LEFT JOIN public.dispute_tickets d ON d.id=c.carrier_dispute_id AND d.tenant_id=c.tenant_id
 WHERE c.id=claim_ref AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'read')
$$;

CREATE FUNCTION orca_claim_list(after_id uuid,filter_status text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF current_setting('app.orca_action',true)<>'claim.read' THEN RAISE EXCEPTION 'CLAIM.FORBIDDEN' USING ERRCODE='42501'; END IF;
 SELECT coalesce(jsonb_agg(public.orca_claim_json(s.id) ORDER BY s.id),'[]'::jsonb) INTO result FROM (
 SELECT c.id FROM public.claims c JOIN public.fulfillment_orders f ON f.id=c.fulfillment_order_id AND f.tenant_id=c.tenant_id
 WHERE public.orca_claim_actor(c.tenant_id,f.warehouse_id,'read') AND (after_id IS NULL OR c.id>after_id)
 AND (filter_status IS NULL OR c.status::text=filter_status) ORDER BY c.id LIMIT 51) s;
 RETURN result;
END $$;

CREATE FUNCTION orca_claim_options(search_text text,after_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF current_setting('app.orca_action',true)<>'claim_options.read' OR length(coalesce(search_text,''))>100 THEN RAISE EXCEPTION 'CLAIM.FORBIDDEN' USING ERRCODE='42501'; END IF;
 SELECT coalesce(jsonb_agg(s.data ORDER BY s.id),'[]'::jsonb) INTO result FROM (
 SELECT fi.id,jsonb_build_object('fulfillmentItemId',fi.id,'fulfillmentOrderId',f.id,'tenantId',f.tenant_id,
 'warehouseId',f.warehouse_id,'orderReference',o.external_order_code,'sequenceNo',f.sequence_no,
 'sku',coalesce(oi.sku_snapshot,product.sku),'productName',coalesce(oi.product_name_snapshot,product.name),'parcelQty',fi.qty,
 'remainingQty',greatest(0,fi.qty-coalesce((SELECT sum(c.affected_qty) FROM public.claims c WHERE c.tenant_id=fi.tenant_id AND c.fulfillment_item_id=fi.id AND c.status<>'REJECTED'),0)),
 'declaredCostVnd',oi.declared_cost_snapshot_vnd::text) data
 FROM public.fulfillment_order_items fi JOIN public.fulfillment_orders f ON f.id=fi.fulfillment_order_id AND f.tenant_id=fi.tenant_id
 JOIN public.orders o ON o.id=f.parent_order_id AND o.tenant_id=f.tenant_id
 LEFT JOIN public.order_items oi ON oi.id=fi.parent_order_item_id AND oi.tenant_id=fi.tenant_id
 JOIN public.products product ON product.id=fi.product_id AND product.tenant_id=fi.tenant_id
 WHERE public.orca_claim_actor(f.tenant_id,f.warehouse_id,'source') AND f.status IN ('PICK_ASSIGNED','PICKING','PICKED','PACKED','PACKED_AWAITING_LABEL','LABEL_VERIFYING','LABEL_CREATED','HANDED_OVER','DISPATCHED','RETURN_PENDING')
 AND NOT EXISTS(SELECT 1 FROM public.claims legacy WHERE legacy.tenant_id=f.tenant_id AND legacy.fulfillment_order_id=f.id AND legacy.fulfillment_item_id IS NULL AND legacy.status<>'REJECTED')
 AND (after_id IS NULL OR fi.id>after_id) AND (coalesce(search_text,'')='' OR strpos(lower(o.external_order_code),lower(search_text))>0 OR strpos(lower(coalesce(oi.sku_snapshot,product.sku,'')),lower(search_text))>0)
 ORDER BY fi.id LIMIT 51) s;
 RETURN result;
END $$;

-- All money-bearing fields are derived here, never accepted from an API amount/cap.
CREATE FUNCTION orca_claim_command(kind text,claim_ref uuid,operation uuid,request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.claims%ROWTYPE; f public.fulfillment_orders%ROWTYPE; fi public.fulfillment_order_items%ROWTYPE;
 contract public.seller_contracts%ROWTYPE; previous public.claim_commands%ROWTYPE; parent public.orders%ROWTYPE;
 cost numeric; cost_source text; units integer; cap numeric; amount numeric; claimed bigint; actor uuid;
 scope text:=current_setting('app.actor_scope',true); a text:=current_setting('app.orca_action',true);
 request_hash text:=encode(sha256(convert_to(request::text,'UTF8')),'hex'); result jsonb; note text:=btrim(request->>'note');
 carrier uuid; dispute uuid; complete boolean; liability public."ClaimResponsibility";
BEGIN
 IF coalesce(kind,'') NOT IN ('OPEN','INVESTIGATE','APPROVE','REJECT') OR operation IS NULL OR claim_ref IS NULL
 OR a IS DISTINCT FROM (CASE kind WHEN 'OPEN' THEN 'claim.create' WHEN 'INVESTIGATE' THEN 'claim_investigation.update' ELSE 'claim_decision.update' END)
 THEN RAISE EXCEPTION 'CLAIM.FORBIDDEN' USING ERRCODE='42501'; END IF;
 actor:=coalesce(nullif(current_setting('app.seller_user',true),'')::uuid,nullif(current_setting('app.platform_user',true),'')::uuid);
 PERFORM pg_advisory_xact_lock(hashtextextended('claim-operation:'||operation::text,0));
 IF kind='OPEN' THEN
  SELECT * INTO fi FROM public.fulfillment_order_items WHERE id=(request->>'fulfillmentItemId')::uuid FOR UPDATE;
  SELECT * INTO f FROM public.fulfillment_orders WHERE id=fi.fulfillment_order_id AND tenant_id=fi.tenant_id;
  IF fi.id IS NULL OR claim_ref<>operation OR NOT public.orca_claim_actor(f.tenant_id,f.warehouse_id,'create') THEN RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501'; END IF;
 ELSE
  SELECT * INTO c FROM public.claims WHERE id=claim_ref FOR UPDATE;
  SELECT * INTO f FROM public.fulfillment_orders WHERE id=c.fulfillment_order_id AND tenant_id=c.tenant_id;
  IF c.id IS NULL OR NOT public.orca_claim_actor(c.tenant_id,f.warehouse_id,CASE kind WHEN 'INVESTIGATE' THEN 'investigate' ELSE 'decide' END) THEN RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501'; END IF;
 END IF;
 SELECT * INTO previous FROM public.claim_commands WHERE id=operation;
 IF previous.id IS NOT NULL THEN
  IF previous.tenant_id<>f.tenant_id OR previous.claim_id<>claim_ref OR previous.actor_scope::text<>scope OR previous.actor_id<>actor
   OR previous.kind<>kind OR previous.request_hash<>request_hash THEN RAISE EXCEPTION 'CLAIM.IDEMPOTENCY_CONFLICT' USING ERRCODE='23505'; END IF;
  RETURN previous.result;
 END IF;
 IF note IS NULL OR length(note) NOT BETWEEN 5 AND 2000 THEN RAISE EXCEPTION 'CLAIM.INPUT_INVALID' USING ERRCODE='22023'; END IF;
 IF kind='OPEN' THEN
  IF f.status NOT IN ('PICK_ASSIGNED','PICKING','PICKED','PACKED','PACKED_AWAITING_LABEL','LABEL_VERIFYING','LABEL_CREATED','HANDED_OVER','DISPATCHED','RETURN_PENDING')
   OR coalesce(request->>'incidentType','') NOT IN ('LOST','DAMAGED') OR coalesce(request->>'affectedQty','') !~ '^[1-9][0-9]{0,9}$'
   OR (request->>'affectedQty')::numeric>2147483647 THEN RAISE EXCEPTION 'CLAIM.INPUT_INVALID' USING ERRCODE='22023'; END IF;
  units:=(request->>'affectedQty')::integer;
  -- A historical claim does not identify an item. Never silently reuse units
  -- whose original claim source has not been reviewed.
  IF EXISTS(SELECT 1 FROM public.claims legacy WHERE legacy.tenant_id=f.tenant_id AND legacy.fulfillment_order_id=f.id
   AND legacy.fulfillment_item_id IS NULL AND legacy.status<>'REJECTED') THEN RAISE EXCEPTION 'CLAIM.LEGACY_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum(affected_qty),0) INTO claimed FROM public.claims WHERE tenant_id=fi.tenant_id AND fulfillment_item_id=fi.id AND status<>'REJECTED';
  IF units>fi.qty-claimed THEN RAISE EXCEPTION 'CLAIM.QUANTITY_EXCEEDED' USING ERRCODE='23514'; END IF;
  IF nullif(request->>'returnOrderId','') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.return_orders r WHERE r.id=(request->>'returnOrderId')::uuid AND r.tenant_id=f.tenant_id AND r.fulfillment_order_id=f.id AND r.origin_warehouse_id=f.warehouse_id) THEN RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501'; END IF;
  SELECT * INTO parent FROM public.orders WHERE id=f.parent_order_id AND tenant_id=f.tenant_id;
  SELECT * INTO contract FROM public.seller_contracts sc WHERE sc.tenant_id=f.tenant_id AND sc.confirmed_at IS NOT NULL
   AND sc.confirmed_at<=parent.created_at AND sc.status IN ('CONFIRMED','TERMINATING','TERMINATED')
   AND sc.effective_from<=(parent.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
   AND (sc.effective_to IS NULL OR sc.effective_to>=(parent.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
   ORDER BY sc.effective_from DESC,sc.confirmed_at DESC,sc.id LIMIT 1;
  IF contract.id IS NULL THEN RAISE EXCEPTION 'CLAIM.CONTRACT_SNAPSHOT_REQUIRED' USING ERRCODE='23514'; END IF;
  SELECT declared_cost_snapshot_vnd INTO cost FROM public.order_items WHERE id=fi.parent_order_item_id AND tenant_id=fi.tenant_id;
  IF cost IS NOT NULL THEN
   cost_source:='ORDER_SNAPSHOT';
   IF nullif(request->>'declaredCostVnd','') IS NOT NULL AND request->>'declaredCostVnd'<>cost::text THEN RAISE EXCEPTION 'CLAIM.DECLARED_COST_MISMATCH' USING ERRCODE='23514'; END IF;
  ELSE
   IF coalesce(request->>'declaredCostVnd','') !~ '^(0|[1-9][0-9]{0,19})$' THEN RAISE EXCEPTION 'CLAIM.DECLARED_COST_REQUIRED' USING ERRCODE='22023'; END IF;
   cost:=(request->>'declaredCostVnd')::numeric; cost_source:=CASE scope WHEN 'TENANT' THEN 'SELLER_DECLARED' ELSE 'OPS_DECLARED' END;
  END IF;
  INSERT INTO public.claims(id,tenant_id,fulfillment_order_id,fulfillment_item_id,contract_id,return_order_id,responsibility,status,
   affected_qty,declared_cost_snapshot_vnd,contract_cap_snapshot_vnd,evidence_key,incident_type,description,declared_cost_source,
   created_by_seller_user_id,created_by_platform_user_id,updated_at)
  VALUES(claim_ref,f.tenant_id,f.id,fi.id,contract.id,nullif(request->>'returnOrderId','')::uuid,NULL,'OPEN',units,cost,contract.claim_cap_vnd,
   'claim:'||claim_ref::text,request->>'incidentType',note,cost_source,CASE WHEN scope='TENANT' THEN actor END,CASE WHEN scope='PLATFORM' THEN actor END,now());
 ELSE
  IF c.fulfillment_item_id IS NULL THEN RAISE EXCEPTION 'CLAIM.LEGACY_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
  IF c.status NOT IN ('OPEN','INVESTIGATING') THEN RAISE EXCEPTION 'CLAIM.CLOSED' USING ERRCODE='23514'; END IF;
  IF coalesce(request->>'expectedVersion','') !~ '^[1-9][0-9]{0,9}$' OR (request->>'expectedVersion')::numeric<>c.version THEN RAISE EXCEPTION 'CLAIM.STALE_VERSION' USING ERRCODE='23514'; END IF;
  IF kind='INVESTIGATE' THEN
   IF coalesce(request->>'responsibility','') NOT IN ('ORCA_WAREHOUSE','CARRIER','SELLER') OR jsonb_typeof(request->'complete') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'CLAIM.INPUT_INVALID' USING ERRCODE='22023'; END IF;
   liability:=(request->>'responsibility')::public."ClaimResponsibility"; complete:=(request->>'complete')::boolean;
   IF complete AND NOT EXISTS(SELECT 1 FROM public.claim_evidence e WHERE e.tenant_id=c.tenant_id AND e.claim_id=c.id AND e.verified_at IS NOT NULL AND e.cancelled_at IS NULL) THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_REQUIRED' USING ERRCODE='23514'; END IF;
   dispute:=c.carrier_dispute_id;
   IF liability='CARRIER' THEN
    SELECT s.carrier_id INTO carrier FROM public.shipments s WHERE s.fulfillment_order_id=f.id AND s.tenant_id=f.tenant_id AND s.cancelled_at IS NULL
     AND s.active AND s.booking_state='CONFIRMED' AND nullif(s.tracking_number,'') IS NOT NULL
     AND s.return_order_id IS NOT DISTINCT FROM c.return_order_id ORDER BY s.created_at DESC,s.id LIMIT 1;
    IF carrier IS NULL THEN RAISE EXCEPTION 'CLAIM.CARRIER_REQUIRED' USING ERRCODE='23514'; END IF;
    IF dispute IS NULL THEN
     dispute:=gen_random_uuid();
     INSERT INTO public.dispute_tickets(id,tenant_id,code,carrier_id,status,total_difference,note,created_by_platform_user_id,updated_at)
     VALUES(dispute,c.tenant_id,'CLAIM-'||c.id::text,carrier,'OPEN',0,'Claim investigation; carrier recovery amount pending. Claim '||c.id::text,actor,now());
    ELSIF NOT EXISTS(SELECT 1 FROM public.dispute_tickets d WHERE d.id=dispute AND d.tenant_id=c.tenant_id AND d.carrier_id=carrier) THEN RAISE EXCEPTION 'CLAIM.CARRIER_DISPUTE_MISMATCH' USING ERRCODE='23514'; END IF;
   END IF;
   UPDATE public.claims SET responsibility=liability,investigated_by_platform_user_id=actor,investigation_note=note,
    investigation_completed_at=CASE WHEN complete THEN now() END,carrier_dispute_id=dispute,status='INVESTIGATING',version=version+1,updated_at=now() WHERE id=c.id;
  ELSE
   IF c.investigation_completed_at IS NULL OR c.investigated_by_platform_user_id IS NULL OR c.responsibility IS NULL THEN RAISE EXCEPTION 'CLAIM.INVESTIGATION_REQUIRED' USING ERRCODE='23514'; END IF;
   IF kind='APPROVE' THEN
    IF c.responsibility='SELLER' THEN RAISE EXCEPTION 'CLAIM.SELLER_NOT_COMPENSABLE' USING ERRCODE='23514'; END IF;
    IF NOT EXISTS(SELECT 1 FROM public.claim_evidence e WHERE e.tenant_id=c.tenant_id AND e.claim_id=c.id AND e.verified_at IS NOT NULL AND e.cancelled_at IS NULL) THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_REQUIRED' USING ERRCODE='23514'; END IF;
    IF c.responsibility='CARRIER' AND NOT EXISTS(SELECT 1 FROM public.dispute_tickets d JOIN public.shipments s ON s.carrier_id=d.carrier_id AND s.tenant_id=d.tenant_id
     WHERE d.id=c.carrier_dispute_id AND d.tenant_id=c.tenant_id AND s.fulfillment_order_id=c.fulfillment_order_id AND s.cancelled_at IS NULL
     AND s.active AND s.booking_state='CONFIRMED' AND nullif(s.tracking_number,'') IS NOT NULL
     AND s.return_order_id IS NOT DISTINCT FROM c.return_order_id) THEN RAISE EXCEPTION 'CLAIM.CARRIER_REQUIRED' USING ERRCODE='23514'; END IF;
    amount:=least(c.affected_qty*c.declared_cost_snapshot_vnd,c.contract_cap_snapshot_vnd);
    UPDATE public.claims SET status='APPROVED',approved_amount_vnd=amount,approved_by_platform_user_id=actor,decision_note=note,version=version+1,updated_at=now() WHERE id=c.id;
    IF amount>0 THEN INSERT INTO public.claim_credit_intents(id,tenant_id,claim_id) VALUES(gen_random_uuid(),c.tenant_id,c.id); END IF;
   ELSE
    UPDATE public.claims SET status='REJECTED',approved_amount_vnd=0,approved_by_platform_user_id=actor,decision_note=note,version=version+1,updated_at=now() WHERE id=c.id;
   END IF;
  END IF;
 END IF;
 SELECT jsonb_build_object('id',x.id,'version',x.version,'status',x.status,'approvedAmountVnd',x.approved_amount_vnd::text,
 'creditState',CASE WHEN x.status='APPROVED' AND x.approved_amount_vnd>0 THEN 'PENDING' WHEN x.status='APPROVED' THEN 'NOT_DUE' ELSE 'NOT_APPROVED' END)
 INTO result FROM public.claims x WHERE x.id=claim_ref;
 INSERT INTO public.claim_commands(id,tenant_id,claim_id,actor_scope,actor_id,kind,request_hash,note,result)
 VALUES(operation,f.tenant_id,claim_ref,scope::public."ActorScope",actor,kind,request_hash,note,result);
 RETURN result;
END $$;

-- Storage verification runs between short transactions in the service. Both sides
-- reauthorize; only this gateway can publish verified metadata or invalidate review.
CREATE FUNCTION orca_claim_evidence_operation(kind text,claim_ref uuid,evidence_ref uuid,request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.claims%ROWTYPE; f public.fulfillment_orders%ROWTYPE; e public.claim_evidence%ROWTYPE;
 actor uuid:=coalesce(nullif(current_setting('app.seller_user',true),'')::uuid,nullif(current_setting('app.platform_user',true),'')::uuid);
 scope text:=current_setting('app.actor_scope',true); a text:=current_setting('app.orca_action',true); result jsonb;
BEGIN
 IF coalesce(kind,'') NOT IN ('PRESIGN','CHECK_UPLOAD','GET_UPLOAD','CONFIRM','CANCEL','GET_DOWNLOAD') OR evidence_ref IS NULL
 OR a IS DISTINCT FROM (CASE WHEN kind IN ('PRESIGN','CHECK_UPLOAD') THEN 'claim_evidence.create'
 WHEN kind IN ('GET_UPLOAD','CONFIRM') THEN 'claim_evidence.update' WHEN kind='CANCEL' THEN 'claim_evidence.delete' ELSE 'claim_evidence.read' END)
 THEN RAISE EXCEPTION 'CLAIM.FORBIDDEN' USING ERRCODE='42501'; END IF;
 SELECT * INTO c FROM public.claims WHERE id=claim_ref FOR UPDATE;
 SELECT * INTO f FROM public.fulfillment_orders WHERE id=c.fulfillment_order_id AND tenant_id=c.tenant_id;
 IF c.id IS NULL OR NOT public.orca_claim_actor(c.tenant_id,f.warehouse_id,CASE WHEN kind='GET_DOWNLOAD' THEN 'photo_read' ELSE 'photo_write' END) THEN RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501'; END IF;
 SELECT * INTO e FROM public.claim_evidence WHERE id=evidence_ref;
 IF e.id IS NOT NULL AND (e.tenant_id<>c.tenant_id OR e.claim_id<>c.id OR e.cancelled_at IS NOT NULL
 OR (kind<>'GET_DOWNLOAD' AND (e.uploader_scope::text<>scope OR e.uploader_id<>actor))) THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_NOT_FOUND' USING ERRCODE='42501'; END IF;
 IF kind='GET_DOWNLOAD' THEN
  IF e.id IS NULL OR e.verified_at IS NULL THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_NOT_FOUND' USING ERRCODE='42501'; END IF;
 ELSIF kind='CANCEL' THEN
  IF e.id IS NULL OR e.verified_at IS NOT NULL THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_FROZEN' USING ERRCODE='23514'; END IF;
  UPDATE public.claim_evidence SET cancelled_at=now() WHERE id=e.id;
  RETURN jsonb_build_object('id',e.id,'cancelled',true);
 ELSIF kind IN ('GET_UPLOAD','CONFIRM') AND e.verified_at IS NOT NULL THEN
  NULL; -- Confirming the same immutable object is safe after a decision too.
 ELSE
  IF c.fulfillment_item_id IS NULL OR c.status NOT IN ('OPEN','INVESTIGATING') THEN RAISE EXCEPTION 'CLAIM.CLOSED' USING ERRCODE='23514'; END IF;
  IF coalesce(request->>'expectedVersion','') !~ '^[1-9][0-9]{0,9}$' OR (request->>'expectedVersion')::numeric<>c.version THEN RAISE EXCEPTION 'CLAIM.STALE_VERSION' USING ERRCODE='23514'; END IF;
  IF kind='PRESIGN' THEN
   IF coalesce(request->>'sha256','') !~ '^[0-9a-f]{64}$' OR coalesce(request->>'contentType','') NOT IN ('image/jpeg','image/png','image/webp')
   OR coalesce(request->>'fileSizeBytes','') !~ '^[0-9]{1,7}$' OR (request->>'fileSizeBytes')::integer NOT BETWEEN 12 AND 5242880 THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_INVALID' USING ERRCODE='22023'; END IF;
   IF e.id IS NOT NULL THEN
    IF e.sha256<>request->>'sha256' OR e.content_type<>request->>'contentType' OR e.file_size_bytes<>(request->>'fileSizeBytes')::integer THEN RAISE EXCEPTION 'CLAIM.IDEMPOTENCY_CONFLICT' USING ERRCODE='23505'; END IF;
    IF e.verified_at IS NOT NULL THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_FROZEN' USING ERRCODE='23514'; END IF;
   ELSE
    IF (SELECT count(*) FROM public.claim_evidence WHERE claim_id=c.id AND tenant_id=c.tenant_id AND cancelled_at IS NULL)>=10 THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_LIMIT' USING ERRCODE='23514'; END IF;
    INSERT INTO public.claim_evidence(id,tenant_id,claim_id,uploader_scope,uploader_id,object_key,content_type,file_size_bytes,sha256)
    VALUES(evidence_ref,c.tenant_id,c.id,scope::public."ActorScope",actor,
     'tenant/'||c.tenant_id::text||'/claims/'||c.id::text||'/evidence/'||evidence_ref::text||'/'||(request->>'sha256'),request->>'contentType',(request->>'fileSizeBytes')::integer,request->>'sha256') RETURNING * INTO e;
   END IF;
  ELSIF e.id IS NULL THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_NOT_FOUND' USING ERRCODE='42501';
  ELSIF kind='CONFIRM' THEN
   UPDATE public.claim_evidence SET verified_at=now() WHERE id=e.id RETURNING * INTO e;
   UPDATE public.claims SET investigation_completed_at=NULL,version=version+1,updated_at=now() WHERE id=c.id;
  ELSIF e.verified_at IS NOT NULL THEN RAISE EXCEPTION 'CLAIM.EVIDENCE_FROZEN' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN jsonb_build_object('id',e.id,'objectKey',e.object_key,'contentType',e.content_type,'fileSizeBytes',e.file_size_bytes,'sha256',e.sha256,'verifiedAt',e.verified_at);
END $$;

-- Claim approvals are durable credit intents. A lease protects restart/parallel
-- sweeps; LedgerFacade remains the single writer of the financial effect.
CREATE FUNCTION orca_claim_credit_lease() RETURNS TABLE(tenant_id uuid,claim_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.orca_action',true) IS DISTINCT FROM 'finance.read'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'claim_credit_sweep'
 OR nullif(current_setting('app.job_id',true),'') IS NOT NULL OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
 OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 OR nullif(current_setting('app.warehouse',true),'') IS NOT NULL THEN RAISE EXCEPTION 'CLAIM.FORBIDDEN' USING ERRCODE='42501'; END IF;
 RETURN QUERY WITH selected AS (SELECT i.id FROM public.claim_credit_intents i WHERE i.completed_at IS NULL AND i.available_at<=now()
 ORDER BY i.available_at,i.id FOR UPDATE SKIP LOCKED LIMIT 50)
 UPDATE public.claim_credit_intents i SET attempts=i.attempts+1,available_at=now()+interval '2 minutes'
 FROM selected s WHERE i.id=s.id RETURNING i.tenant_id,i.claim_id;
END $$;

CREATE FUNCTION orca_claim_credit_finish(seller uuid,claim_ref uuid,succeeded boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.orca_action',true) IS DISTINCT FROM 'finance.update'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'claim_credit_sweep'
 OR current_setting('app.job_id',true) IS DISTINCT FROM claim_ref::text OR current_setting('app.current_tenant',true) IS DISTINCT FROM seller::text
 OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 OR nullif(current_setting('app.warehouse',true),'') IS NOT NULL THEN RAISE EXCEPTION 'CLAIM.FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF succeeded AND NOT EXISTS(SELECT 1 FROM public.claims c JOIN public.seller_ledger_entries l
 ON l.tenant_id=c.tenant_id AND l.source_id=c.id AND l.source_type='APPROVED_CLAIM' AND l.component_key='CLAIM'
 WHERE c.id=claim_ref AND c.tenant_id=seller AND c.status='CREDITED' AND l.entry_type='CLAIM_CREDIT'
 AND l.account_kind='OPERATING' AND l.signed_amount_vnd=c.approved_amount_vnd AND l.evidence_ref=c.evidence_key) THEN RAISE EXCEPTION 'CLAIM.CREDIT_NOT_COMMITTED' USING ERRCODE='23514'; END IF;
 UPDATE public.claim_credit_intents SET completed_at=CASE WHEN succeeded THEN now() END,
 available_at=now()+interval '1 minute'*least(60,greatest(1,attempts)),last_error=CASE WHEN NOT succeeded THEN 'CLAIM.CREDIT_RETRY_PENDING' END
 WHERE tenant_id=seller AND claim_id=claim_ref AND completed_at IS NULL;
END $$;

CREATE FUNCTION orca_claim_journal_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Claim journal is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER claim_command_immutable BEFORE UPDATE OR DELETE ON claim_commands FOR EACH ROW EXECUTE FUNCTION orca_claim_journal_immutable();

-- Keep every existing non-API predicate verbatim (including ledger workers).
-- API callers read scoped rows but write only through the reviewed gateways.
DO $$ DECLARE p record; u text; c text; BEGIN
 FOR p IN SELECT pol.polname,pg_get_expr(pol.polqual,pol.polrelid) old_using,pg_get_expr(pol.polwithcheck,pol.polrelid) old_check
 FROM pg_policy pol WHERE pol.polrelid='public.claims'::regclass LOOP
  u:=CASE WHEN p.old_using IS NOT NULL THEN format('(CASE WHEN session_user IN (''app_user'',''orca_app'') THEN %s ELSE (%s) END)',
   CASE WHEN p.polname LIKE 'orca_read%' THEN 'public.orca_claim_visible(id)' ELSE 'false' END,p.old_using) END;
  c:=CASE WHEN p.old_check IS NOT NULL THEN format('(CASE WHEN session_user IN (''app_user'',''orca_app'') THEN false ELSE (%s) END)',p.old_check) END;
  EXECUTE format('ALTER POLICY %I ON public.claims%s%s',p.polname,CASE WHEN u IS NOT NULL THEN ' USING ('||u||')' ELSE '' END,CASE WHEN c IS NOT NULL THEN ' WITH CHECK ('||c||')' ELSE '' END);
 END LOOP;
END $$;
ALTER TABLE claim_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE claim_evidence FORCE ROW LEVEL SECURITY;
ALTER TABLE claim_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE claim_commands FORCE ROW LEVEL SECURITY;
ALTER TABLE claim_credit_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE claim_credit_intents FORCE ROW LEVEL SECURITY;
CREATE POLICY claim_evidence_read ON claim_evidence FOR SELECT USING (orca_claim_visible(claim_id) AND cancelled_at IS NULL
 AND (verified_at IS NOT NULL OR (uploader_scope::text=current_setting('app.actor_scope',true)
 AND uploader_id=coalesce(nullif(current_setting('app.seller_user',true),'')::uuid,nullif(current_setting('app.platform_user',true),'')::uuid))));
CREATE POLICY claim_commands_read ON claim_commands FOR SELECT USING (orca_claim_visible(claim_id));
-- Intents expose no direct table policy; only tightly scoped worker RPCs.
REVOKE ALL ON FUNCTION orca_claim_actor(uuid,uuid,text),orca_claim_visible(uuid),orca_claim_json(uuid),orca_claim_list(uuid,text),
 orca_claim_options(text,uuid),orca_claim_command(text,uuid,uuid,jsonb),orca_claim_evidence_operation(text,uuid,uuid,jsonb),
 orca_claim_credit_lease(),orca_claim_credit_finish(uuid,uuid,boolean),orca_claim_journal_immutable() FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_claim_actor(uuid,uuid,text),public.orca_claim_visible(uuid),public.orca_claim_json(uuid),public.orca_claim_list(uuid,text),public.orca_claim_options(text,uuid),public.orca_claim_command(text,uuid,uuid,jsonb),public.orca_claim_evidence_operation(text,uuid,uuid,jsonb) TO %I',principal);
   EXECUTE format('GRANT SELECT ON public.claim_evidence,public.claim_commands TO %I',principal);
  END IF;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION orca_claim_credit_lease(),orca_claim_credit_finish(uuid,uuid,boolean),orca_claim_visible(uuid) TO orca_worker_app;
COMMIT;
