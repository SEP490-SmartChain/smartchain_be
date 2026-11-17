BEGIN;
SET LOCAL lock_timeout='10s';

-- Carriers can skip intermediate statuses (return without a failed attempt, a lost "picked" callback).
-- Allow forward skips so shipments are not stuck; keep terminal states closed. Mirrors shipment-status.ts TRANSITIONS.
-- CREATE OR REPLACE keeps the existing REVOKE/GRANT on the function.
CREATE OR REPLACE FUNCTION orca_tracking_apply_event(
 p_receipt_id uuid,p_shipment_id uuid,p_expected_status text,p_apply boolean,p_ignore_reason text,
 p_events jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.carrier_webhook_receipts%ROWTYPE; s public.shipments%ROWTYPE; external_id text; stored_status text; ev jsonb; inserted integer;
 parent_id uuid; parent_status public."OrderStatus"; next_parent_status public."OrderStatus";
 child_total integer; delivered_count integer; returned_count integer; cancelled_count integer; moving_count integer;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
  OR current_setting('app.system_job',true) IS DISTINCT FROM 'tracking_ingest'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update'
  OR current_setting('app.job_id',true) IS DISTINCT FROM p_receipt_id::text
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN
  RAISE EXCEPTION 'Invalid tracking apply context' USING ERRCODE='42501';
 END IF;
 IF p_apply = (p_ignore_reason IS NOT NULL) OR jsonb_typeof(p_events) IS DISTINCT FROM 'array' OR jsonb_array_length(p_events)>2 THEN
  RAISE EXCEPTION 'Invalid tracking apply request' USING ERRCODE='22023';
 END IF;
 SELECT * INTO r FROM public.carrier_webhook_receipts WHERE id=p_receipt_id FOR UPDATE;
 IF NOT FOUND OR r.status<>'RECEIVED' THEN RETURN 'RECEIPT_CLOSED'; END IF;
 -- Serialize sibling callbacks on the parent before locking their shipment. Otherwise
 -- each callback can observe the other child's pre-commit state and lose the roll-up.
 SELECT f.parent_order_id INTO parent_id FROM public.shipments x
 JOIN public.fulfillment_orders f ON f.id=x.fulfillment_order_id AND f.tenant_id=x.tenant_id
 JOIN public.carriers c ON c.id=x.carrier_id
 WHERE x.id=p_shipment_id AND c.code=r.carrier_code AND x.tracking_number=r.tracking_number AND x.active;
 IF parent_id IS NULL THEN RAISE EXCEPTION 'Receipt does not reference an active shipment' USING ERRCODE='42501'; END IF;
 SELECT status INTO parent_status FROM public.orders WHERE id=parent_id FOR UPDATE;
 SELECT * INTO s FROM public.shipments x WHERE x.id=p_shipment_id
  AND x.carrier_id=(SELECT c.id FROM public.carriers c WHERE c.code=r.carrier_code) AND x.tracking_number=r.tracking_number AND x.active FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Receipt does not reference this shipment' USING ERRCODE='42501'; END IF;
 -- Optimistic guard: the worker decided on this status; if another worker moved it meanwhile, re-decide.
 IF s.status IS DISTINCT FROM p_expected_status THEN RETURN 'CONFLICT'; END IF;
 -- Recheck the checkpoint inside the write lock (including status cycles A -> B -> A).
 IF p_apply AND (r.mapping_kind<>'STATUS' OR r.mapped_status IS NULL
  OR r.event_time < s.last_event_at OR r.mapped_status=s.status) THEN RETURN 'CONFLICT'; END IF;
 IF p_apply AND NOT (
  (s.status='LABEL_CREATED' AND r.mapped_status IN ('PICKED_UP','IN_TRANSIT','DELIVERED','DELIVERY_FAILED','CANCELLED')) OR
  (s.status='PICKED_UP' AND r.mapped_status IN ('IN_TRANSIT','DELIVERED','DELIVERY_FAILED','RETURNING','RETURNED')) OR
  (s.status='IN_TRANSIT' AND r.mapped_status IN ('DELIVERED','DELIVERY_FAILED','RETURNING','RETURNED')) OR
  (s.status='DELIVERY_FAILED' AND r.mapped_status IN ('IN_TRANSIT','DELIVERED','RETURNING','RETURNED')) OR
  (s.status='RETURNING' AND r.mapped_status='RETURNED')) THEN
  RAISE EXCEPTION 'Invalid tracking transition' USING ERRCODE='22023';
 END IF;
 external_id=r.dedupe_key;
 stored_status=CASE WHEN p_apply THEN r.mapped_status WHEN r.mapping_kind='STATUS' THEN r.mapped_status ELSE 'UNMAPPED' END;
 INSERT INTO public.tracking_events(id,tenant_id,shipment_id,external_event_id,event_code,standard_status,event_time,description,is_applied,ignore_reason,updated_at)
  VALUES(gen_random_uuid(),s.tenant_id,s.id,external_id,r.raw_code,stored_status,r.event_time,left(r.reason,500),p_apply,p_ignore_reason,now())
  ON CONFLICT(shipment_id,external_event_id) DO NOTHING;
 GET DIAGNOSTICS inserted = ROW_COUNT;
 IF inserted=0 THEN RETURN 'DUPLICATE'; END IF;
 IF p_apply THEN
  IF jsonb_array_length(p_events) NOT IN (1,2) THEN
   RAISE EXCEPTION 'Applied tracking event requires a durable outbound event' USING ERRCODE='22023';
  END IF;
  UPDATE public.shipments SET status=r.mapped_status,last_event_at=r.event_time,
   picked_up_at=CASE WHEN r.mapped_status='PICKED_UP' THEN coalesce(picked_up_at,r.event_time) ELSE picked_up_at END,
   delivered_at=CASE WHEN r.mapped_status='DELIVERED' THEN r.event_time ELSE delivered_at END,
   cancelled_at=CASE WHEN r.mapped_status='CANCELLED' THEN r.event_time ELSE cancelled_at END,
   updated_at=now()
  WHERE id=s.id;
  IF s.direction='OUTBOUND' THEN
   SELECT count(*),count(*) FILTER(WHERE child_status='DELIVERED'),
    count(*) FILTER(WHERE child_status='RETURNED'),count(*) FILTER(WHERE child_status='CANCELLED'),
    count(*) FILTER(WHERE child_status IN ('PICKED_UP','IN_TRANSIT','DELIVERY_FAILED','RETURNING'))
   INTO child_total,delivered_count,returned_count,cancelled_count,moving_count
   FROM (
    SELECT coalesce((SELECT sh.status FROM public.shipments sh
     WHERE sh.fulfillment_order_id=f.id AND sh.tenant_id=f.tenant_id AND sh.active AND sh.direction='OUTBOUND'
     ORDER BY sh.created_at DESC,sh.id LIMIT 1),f.status::text) AS child_status
    FROM public.fulfillment_orders f WHERE f.parent_order_id=parent_id AND f.tenant_id=s.tenant_id
   ) children;
   next_parent_status=CASE
    WHEN child_total>0 AND delivered_count=child_total THEN 'DELIVERED'::public."OrderStatus"
    WHEN child_total>0 AND returned_count=child_total THEN 'RETURNED'::public."OrderStatus"
    WHEN child_total>0 AND cancelled_count=child_total THEN 'CANCELLED'::public."OrderStatus"
    WHEN delivered_count>0 THEN 'PARTIALLY_DELIVERED'::public."OrderStatus"
    WHEN moving_count>0 OR returned_count>0 THEN 'IN_TRANSIT'::public."OrderStatus"
    ELSE parent_status END;
   IF next_parent_status IS DISTINCT FROM parent_status AND parent_status NOT IN ('CANCELLED','FAILED') THEN
    UPDATE public.orders SET status=next_parent_status,version=version+1,updated_at=now() WHERE id=parent_id;
    INSERT INTO public.order_status_history(id,tenant_id,order_id,from_status,to_status,reason,actor_scope,system_reference,updated_at)
     VALUES(gen_random_uuid(),s.tenant_id,parent_id,parent_status,next_parent_status,'Carrier tracking aggregate','SYSTEM',r.id::text,now());
   END IF;
  END IF;
  FOR ev IN SELECT * FROM jsonb_array_elements(p_events) LOOP
   IF coalesce(ev->>'eventType','') NOT IN ('shipment.status_changed','shipment.returned') OR ev->>'ownerScope' IS DISTINCT FROM 'TENANT'
    OR ev->>'tenantId' IS DISTINCT FROM s.tenant_id::text OR ev->>'warehouseId' IS DISTINCT FROM s.warehouse_id::text
    OR ev->'payload'->>'shipmentId' IS DISTINCT FROM s.id::text OR ev->'payload'->>'externalEventId' IS DISTINCT FROM external_id
    OR ev->'payload'->>'fulfillmentOrderId' IS DISTINCT FROM s.fulfillment_order_id::text
    OR ev->'payload'->>'orderId' IS DISTINCT FROM parent_id::text
    OR ev->'payload'->>'status' IS DISTINCT FROM r.mapped_status OR ev->'payload'->>'previousStatus' IS DISTINCT FROM s.status
    OR (ev->>'schemaVersion')::integer IS DISTINCT FROM 1 OR octet_length(ev::text)>65536 THEN
    RAISE EXCEPTION 'Event does not match the applied transition' USING ERRCODE='22023';
   END IF;
   INSERT INTO public.outbox_events(id,tenant_id,warehouse_id,owner_scope,aggregate_type,aggregate_id,type,schema_version,payload,updated_at)
    VALUES((ev->>'eventId')::uuid,s.tenant_id,s.warehouse_id,'TENANT','shipment',s.id,ev->>'eventType',1,ev,now());
  END LOOP;
 ELSIF jsonb_array_length(p_events)<>0 THEN
  RAISE EXCEPTION 'Ignored events cannot publish outbox events' USING ERRCODE='22023';
 END IF;
 IF NOT p_apply AND p_ignore_reason='SAME_STATUS' THEN
  UPDATE public.shipments SET last_event_at=greatest(last_event_at,r.event_time) WHERE id=s.id;
 END IF;
 IF p_ignore_reason IN ('UNMAPPED','INVALID_TRANSITION') THEN
  INSERT INTO public.operational_exceptions(id,tenant_id,warehouse_id,aggregate_type,aggregate_id,reason_code,status,correlation_id,evidence_refs,order_id,updated_at)
   VALUES(gen_random_uuid(),s.tenant_id,s.warehouse_id,'carrier_tracking_receipt',r.id,
    CASE WHEN p_ignore_reason='UNMAPPED' THEN 'TRACKING.UNMAPPED_STATUS' ELSE 'TRACKING.INVALID_TRANSITION' END,
    'OPEN',r.id::text,jsonb_build_object('receiptId',r.id,'shipmentId',s.id,'rawCode',r.raw_code),parent_id,now())
   ON CONFLICT DO NOTHING;
 END IF;
 RETURN CASE WHEN p_apply THEN 'APPLIED' ELSE 'RECORDED' END;
END $$;
COMMIT;
