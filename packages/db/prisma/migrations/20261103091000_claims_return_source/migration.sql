BEGIN;
SET LOCAL lock_timeout='3s';

-- Private validator: an explicitly return-bound claim may only consume that
-- immutable manifest's item quantities, including lost units not yet received.
CREATE FUNCTION orca_claim_return_units(claim_ref uuid,item_ref uuid,return_ref uuid,units integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE fi public.fulfillment_order_items; f public.fulfillment_orders; r public.return_orders;
 available_units bigint; consumed_units bigint;
BEGIN
 IF return_ref IS NULL THEN RETURN; END IF;
 SELECT * INTO fi FROM public.fulfillment_order_items WHERE id=item_ref FOR UPDATE;
 SELECT * INTO f FROM public.fulfillment_orders WHERE id=fi.fulfillment_order_id AND tenant_id=fi.tenant_id;
 SELECT * INTO r FROM public.return_orders WHERE id=return_ref FOR UPDATE;
 IF fi.id IS NULL OR f.id IS NULL OR r.id IS NULL OR r.tenant_id<>f.tenant_id
 OR r.fulfillment_order_id<>f.id OR r.origin_warehouse_id<>f.warehouse_id
 THEN RAISE EXCEPTION 'CLAIM.NOT_FOUND' USING ERRCODE='42501'; END IF;
 SELECT coalesce(sum(line.requested_qty),0) INTO available_units FROM public.return_lines line
 JOIN public.fulfillment_item_lots lot ON lot.id=line.fulfillment_item_lot_id
  AND lot.tenant_id=line.tenant_id AND lot.warehouse_id=line.warehouse_id
 WHERE line.return_order_id=r.id AND line.tenant_id=f.tenant_id AND line.warehouse_id=f.warehouse_id
 AND lot.fulfillment_item_id=fi.id;
 SELECT coalesce(sum(c.affected_qty),0) INTO consumed_units FROM public.claims c
 WHERE c.tenant_id=f.tenant_id AND c.fulfillment_item_id=fi.id AND c.return_order_id=r.id
 AND c.id<>claim_ref AND c.status<>'REJECTED';
 IF units>available_units-consumed_units THEN RAISE EXCEPTION 'CLAIM.QUANTITY_EXCEEDED' USING ERRCODE='23514'; END IF;
END $$;
REVOKE ALL ON FUNCTION orca_claim_return_units(uuid,uuid,uuid,integer) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app','orca_worker_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   EXECUTE format('REVOKE ALL ON FUNCTION public.orca_claim_return_units(uuid,uuid,uuid,integer) FROM %I',principal);
  END IF;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION orca_claim_command(kind text,claim_ref uuid,operation uuid,request jsonb) RETURNS jsonb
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
  PERFORM public.orca_claim_return_units(claim_ref,fi.id,nullif(request->>'returnOrderId','')::uuid,units);
  SELECT * INTO parent FROM public.orders WHERE id=f.parent_order_id AND tenant_id=f.tenant_id;
  SELECT * INTO contract FROM public.seller_contracts sc WHERE sc.tenant_id=f.tenant_id AND ((sc.contract_kind='STANDARD' AND sc.accepted_at IS NOT NULL AND sc.accepted_at<=parent.created_at
    AND sc.status IN ('ACCEPTED','CONFIRMED','TERMINATING','TERMINATED'))
    OR (sc.contract_kind='CUSTOM' AND sc.confirmed_at IS NOT NULL AND sc.confirmed_at<=parent.created_at
    AND sc.status IN ('CONFIRMED','TERMINATING','TERMINATED')))
   AND sc.effective_from<=(parent.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
   AND (sc.effective_to IS NULL OR sc.effective_to>=(parent.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
   ORDER BY sc.effective_from DESC,(CASE WHEN sc.contract_kind='STANDARD' THEN sc.accepted_at ELSE sc.confirmed_at END) DESC,sc.id LIMIT 1;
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
     AND s.booking_state IN ('CONFIRMED','COMPLETED') AND s.status<>'CANCELLED' AND nullif(s.tracking_number,'') IS NOT NULL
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
     AND s.booking_state IN ('CONFIRMED','COMPLETED') AND s.status<>'CANCELLED' AND nullif(s.tracking_number,'') IS NOT NULL
     AND s.return_order_id IS NOT DISTINCT FROM c.return_order_id) THEN RAISE EXCEPTION 'CLAIM.CARRIER_REQUIRED' USING ERRCODE='23514'; END IF;
    PERFORM public.orca_claim_return_units(c.id,c.fulfillment_item_id,c.return_order_id,c.affected_qty);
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
COMMIT;
