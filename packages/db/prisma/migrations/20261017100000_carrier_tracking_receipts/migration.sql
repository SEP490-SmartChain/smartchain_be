BEGIN;
SET LOCAL lock_timeout='10s';

-- SS-1266 carrier tracking webhooks. Verify on a disposable DB before project deployment.
-- Raw carrier bodies are never stored; the API stores the normalised event plus a hash of the canonical event.

ALTER TABLE shipments ADD COLUMN last_event_at timestamptz;
ALTER TABLE tracking_events
 ADD COLUMN is_applied boolean NOT NULL DEFAULT true,
 ADD COLUMN ignore_reason text,
 ADD CONSTRAINT tracking_event_ignore_reason_check CHECK(
  (is_applied AND ignore_reason IS NULL) OR
  (NOT is_applied AND ignore_reason IN ('STALE_EVENT','SAME_STATUS','INVALID_TRANSITION','INFORMATIONAL','UNMAPPED')));

INSERT INTO standard_shipment_statuses(code,name,is_terminal,triggers_reconciliation,updated_at) VALUES
 ('PICKED_UP','Picked up',false,false,now()),
 ('IN_TRANSIT','In transit',false,false,now()),
 ('DELIVERED','Delivered',true,true,now()),
 ('DELIVERY_FAILED','Delivery failed',false,false,now()),
 ('RETURNING','Returning',false,false,now()),
 ('RETURNED','Returned',true,true,now()),
 ('CANCELLED','Cancelled',true,false,now()),
 ('UNMAPPED','Unmapped carrier status',false,false,now())
ON CONFLICT(code) DO NOTHING;

CREATE TABLE carrier_webhook_receipts (
 id uuid PRIMARY KEY,
 carrier_code text NOT NULL,
 dedupe_key text NOT NULL,
 tracking_number text NOT NULL,
 client_reference text,
 raw_code text NOT NULL,
 event_time timestamptz NOT NULL,
 mapping_kind text NOT NULL,
 mapped_status text,
 reason text,
 payload_hash text NOT NULL,
 status text NOT NULL DEFAULT 'RECEIVED',
 attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now(),
 result text,
 last_error text,
 received_at timestamptz NOT NULL DEFAULT now(),
 processed_at timestamptz,
 CONSTRAINT carrier_receipt_carrier_check CHECK(carrier_code IN ('GHN','GHTK')),
 CONSTRAINT carrier_receipt_hash_check CHECK(dedupe_key~'^[a-f0-9]{64}$' AND payload_hash~'^[a-f0-9]{64}$'),
 CONSTRAINT carrier_receipt_state_check CHECK(status IN ('RECEIVED','PROCESSED','FAILED') AND attempts>=0),
 CONSTRAINT carrier_receipt_mapping_check CHECK(
  (mapping_kind='STATUS' AND mapped_status IN ('LABEL_CREATED','PICKED_UP','IN_TRANSIT','DELIVERED','DELIVERY_FAILED','RETURNING','RETURNED','CANCELLED'))
  OR (mapping_kind IN ('INFORMATIONAL','UNMAPPED') AND mapped_status IS NULL)),
 CONSTRAINT carrier_receipt_lengths_check CHECK(length(tracking_number) BETWEEN 1 AND 100 AND length(raw_code) BETWEEN 1 AND 50
  AND (client_reference IS NULL OR length(client_reference)<=100) AND (reason IS NULL OR length(reason)<=500))
);
CREATE UNIQUE INDEX carrier_webhook_receipt_unique ON carrier_webhook_receipts(carrier_code,dedupe_key);
CREATE INDEX carrier_webhook_receipts_status_available_at_idx ON carrier_webhook_receipts(status,available_at);
-- One operational case per receipt/reason, even after a worker crash and replay.
CREATE UNIQUE INDEX tracking_receipt_exception_unique
 ON operational_exceptions(aggregate_id,reason_code)
 WHERE aggregate_type='carrier_tracking_receipt';
-- Timeline inherits the shipment's seller/warehouse visibility, never a separate admin bypass.
ALTER TABLE tracking_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tracking_shipment_read ON tracking_events FOR SELECT USING (
 current_setting('app.actor_scope',true) IN ('TENANT','PLATFORM')
 AND current_setting('app.orca_action',true)='shipment.read'
 AND EXISTS(SELECT 1 FROM shipments s WHERE s.id=shipment_id AND s.tenant_id=tracking_events.tenant_id));
CREATE POLICY tracking_shipment_read_guard ON tracking_events AS RESTRICTIVE FOR SELECT USING (
 current_setting('app.actor_scope',true) IN ('TENANT','PLATFORM')
 AND current_setting('app.orca_action',true)='shipment.read'
 AND EXISTS(SELECT 1 FROM shipments s WHERE s.id=shipment_id AND s.tenant_id=tracking_events.tenant_id));

ALTER TABLE carrier_webhook_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE carrier_webhook_receipts FORCE ROW LEVEL SECURITY;
CREATE FUNCTION orca_carrier_webhook_admission(carrier text,event_ref text) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT current_user IN ('app_user','orca_app') AND current_setting('app.actor_scope',true)='CARRIER_WEBHOOK'
  AND current_setting('app.orca_action',true)='carrier_webhook.create'
  AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
  AND nullif(current_setting('app.current_tenant',true),'') IS NULL
  AND carrier=current_setting('app.carrier_code',true) AND event_ref=current_setting('app.carrier_event_ref',true);
$$;
CREATE FUNCTION orca_carrier_receipt_worker(id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT current_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
  AND current_setting('app.system_job',true)='tracking_ingest'
  AND current_setting('app.orca_action',true) IN ('carrier_webhook.read','carrier_webhook.update')
  AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
  AND nullif(current_setting('app.current_tenant',true),'') IS NULL
  AND (current_setting('app.orca_action',true)='carrier_webhook.read' OR id::text=current_setting('app.job_id',true));
$$;
CREATE POLICY carrier_receipt_read ON carrier_webhook_receipts FOR SELECT USING(orca_carrier_webhook_admission(carrier_code,dedupe_key) OR orca_carrier_receipt_worker(id));
CREATE POLICY carrier_receipt_insert ON carrier_webhook_receipts FOR INSERT WITH CHECK(orca_carrier_webhook_admission(carrier_code,dedupe_key) AND status='RECEIVED' AND attempts=0 AND processed_at IS NULL AND last_error IS NULL AND result IS NULL);
CREATE POLICY carrier_receipt_update ON carrier_webhook_receipts FOR UPDATE USING(orca_carrier_receipt_worker(id)) WITH CHECK(orca_carrier_receipt_worker(id));
CREATE POLICY carrier_receipt_read_guard ON carrier_webhook_receipts AS RESTRICTIVE FOR SELECT USING(orca_carrier_webhook_admission(carrier_code,dedupe_key) OR orca_carrier_receipt_worker(id));
CREATE POLICY carrier_receipt_insert_guard ON carrier_webhook_receipts AS RESTRICTIVE FOR INSERT WITH CHECK(orca_carrier_webhook_admission(carrier_code,dedupe_key) AND status='RECEIVED' AND attempts=0 AND processed_at IS NULL AND last_error IS NULL AND result IS NULL);
CREATE POLICY carrier_receipt_update_guard ON carrier_webhook_receipts AS RESTRICTIVE FOR UPDATE USING(orca_carrier_receipt_worker(id)) WITH CHECK(orca_carrier_receipt_worker(id));
CREATE FUNCTION orca_carrier_receipt_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (to_jsonb(NEW)-ARRAY['status','attempts','available_at','result','last_error','processed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','attempts','available_at','result','last_error','processed_at']) THEN
  RAISE EXCEPTION 'Carrier callback identity and evidence are immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_carrier_receipt_immutable BEFORE UPDATE ON carrier_webhook_receipts FOR EACH ROW EXECUTE FUNCTION orca_carrier_receipt_immutable();
GRANT SELECT ON carrier_webhook_receipts TO orca_worker_app;
GRANT UPDATE(status,attempts,available_at,result,last_error,processed_at) ON carrier_webhook_receipts TO orca_worker_app;

-- The worker never gets broad shipments/tracking_events/outbox grants. These two definer functions are its only write path.
-- Both are bound to the worker principal, the tracking_ingest job and a receipt id that must reference the same event.
CREATE FUNCTION orca_tracking_find_shipment(p_receipt_id uuid) RETURNS TABLE(
 shipment_id uuid,status text,last_event_at timestamptz,tenant_id uuid,warehouse_id uuid,fulfillment_order_id uuid,order_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT s.id,s.status,s.last_event_at,s.tenant_id,s.warehouse_id,s.fulfillment_order_id,f.parent_order_id
 FROM public.carrier_webhook_receipts r
 JOIN public.carriers c ON c.code=r.carrier_code
 JOIN public.shipments s ON s.carrier_id=c.id AND s.tracking_number=r.tracking_number
 JOIN public.fulfillment_orders f ON f.id=s.fulfillment_order_id AND f.tenant_id=s.tenant_id
 WHERE r.id=p_receipt_id AND session_user='orca_worker_app'
 AND s.active
 AND current_setting('app.actor_scope',true)='SYSTEM' AND current_setting('app.system_job',true)='tracking_ingest'
 AND current_setting('app.orca_action',true)='shipment.read' AND current_setting('app.job_id',true)=p_receipt_id::text
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
$$;
REVOKE ALL ON FUNCTION orca_tracking_find_shipment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_tracking_find_shipment(uuid) TO orca_worker_app;

CREATE FUNCTION orca_tracking_apply_event(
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
  (s.status='LABEL_CREATED' AND r.mapped_status IN ('PICKED_UP','IN_TRANSIT','CANCELLED')) OR
  (s.status='PICKED_UP' AND r.mapped_status IN ('IN_TRANSIT','DELIVERED','DELIVERY_FAILED')) OR
  (s.status='IN_TRANSIT' AND r.mapped_status IN ('DELIVERED','DELIVERY_FAILED')) OR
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
REVOKE ALL ON FUNCTION orca_tracking_apply_event(uuid,uuid,text,boolean,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_tracking_apply_event(uuid,uuid,text,boolean,text,jsonb) TO orca_worker_app;
COMMIT;
