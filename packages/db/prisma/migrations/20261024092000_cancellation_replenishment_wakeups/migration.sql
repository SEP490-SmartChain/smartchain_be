BEGIN;
SET LOCAL lock_timeout='5s';
-- Wake matching BACKORDERs from committed sellable availability after release or physical putback.
-- Preserve expired-reservation renewal, actor gates and durable event/parent delivery cursors.
CREATE OR REPLACE FUNCTION orca_allocation_events() RETURNS TABLE(id uuid,tenant_id uuid,order_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT e.id,e.tenant_id,o.id FROM public.outbox_events e JOIN public.orders o ON o.tenant_id=e.tenant_id
 WHERE session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='allocation_relay' AND current_setting('app.orca_action',true)='outbox.read'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND e.status='PENDING' AND e.available_at<=now()
 AND NOT EXISTS(SELECT 1 FROM public.allocation_event_targets sent WHERE sent.event_id=e.id AND sent.order_id=o.id)
 AND ((e.type='order.validated' AND e.aggregate_id=o.id AND o.status='VALIDATED')
 OR (e.type IN ('inventory.move_committed','inventory.return_in_committed','inventory.release_committed','inventory.putback_committed') AND o.status='BACKORDER' AND o.hold_reason IS NULL
   AND EXISTS(SELECT 1 FROM public.order_items i JOIN public.inventory_stocks s ON s.product_id=i.product_id AND s.tenant_id=i.tenant_id
     WHERE i.order_id=o.id AND s.stock_state='SELLABLE' AND s.available_qty>0 AND e.payload->'stockIds' ? s.id::text))
 OR (e.type='inventory.release_committed' AND o.status='ALLOCATED' AND o.hold_reason IS NULL
   AND EXISTS(SELECT 1 FROM public.inventory_reservations r JOIN public.fulfillment_orders f ON f.id=r.fulfillment_order_id AND f.tenant_id=r.tenant_id
    WHERE f.parent_order_id=o.id AND f.status='STOCK_RESERVED' AND r.status='EXPIRED' AND r.assigned_at IS NULL AND r.consumed_qty=0
    AND e.payload->>'operationKey'='ttl:'||r.id::text
    AND NOT EXISTS(SELECT 1 FROM public.inventory_operation_records done WHERE done.tenant_id=r.tenant_id AND done.operation_key='renew:'||r.id::text))))
 ORDER BY o.created_at,o.id,e.created_at,e.id LIMIT 100
$$;
CREATE OR REPLACE FUNCTION orca_allocation_ack(event_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'allocation_relay' OR current_setting('app.orca_action',true) IS DISTINCT FROM 'outbox.read'
 THEN RAISE EXCEPTION 'Invalid allocation relay' USING ERRCODE='42501'; END IF;
 -- Only acknowledge when every affected parent was enqueued: relay calls this once per full event batch.
 UPDATE public.outbox_events SET status='PUBLISHED',published_at=now(),updated_at=now()
 WHERE id=event_id AND type IN ('order.validated','inventory.move_committed','inventory.return_in_committed','inventory.release_committed','inventory.putback_committed') AND status='PENDING';
END $$;
CREATE OR REPLACE FUNCTION orca_allocation_target_sent(event_ref uuid,parent_ref uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'allocation_relay' OR current_setting('app.orca_action',true) IS DISTINCT FROM 'outbox.read'
 THEN RAISE EXCEPTION 'Invalid target relay context' USING ERRCODE='42501'; END IF;
 INSERT INTO public.allocation_event_targets(event_id,order_id,tenant_id)
 SELECT e.id,o.id,o.tenant_id FROM public.outbox_events e JOIN public.orders o ON o.tenant_id=e.tenant_id
 WHERE e.id=event_ref AND o.id=parent_ref AND e.type IN ('order.validated','inventory.move_committed','inventory.return_in_committed','inventory.release_committed','inventory.putback_committed')
 ON CONFLICT DO NOTHING;
END $$;



CREATE OR REPLACE FUNCTION orca_request_order_cancel(parent_ref uuid,operation_ref uuid,expected integer,note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE own public.orders; previous public.order_cancellations;actor uuid;
BEGIN
 IF current_setting('app.orca_action',true)<>'order_cancel.create' OR public.orca_cancel_actor(parent_ref) IS NOT TRUE THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
 IF operation_ref IS NULL OR expected IS NULL OR expected<1 OR note IS NULL OR length(note) NOT BETWEEN 1 AND 500 THEN RETURN jsonb_build_object('error','INVALID_CANCELLATION'); END IF;
 actor=coalesce(nullif(current_setting('app.seller_user',true),''),nullif(current_setting('app.platform_user',true),''))::uuid;
 SELECT * INTO own FROM public.orders WHERE id=parent_ref FOR UPDATE;
 SELECT * INTO previous FROM public.order_cancellations WHERE order_id=parent_ref;
 IF previous.order_id IS NOT NULL THEN
  IF previous.operation_id<>operation_ref OR previous.reason<>note OR previous.actor_id<>actor OR previous.expected_version<>expected THEN RETURN jsonb_build_object('error','IDEMPOTENCY_CONFLICT'); END IF;
  RETURN public.orca_order_cancel_status(parent_ref);
 END IF;
 IF own.version<>expected THEN RETURN jsonb_build_object('error','STALE_VERSION'); END IF;
 IF own.status::text IN ('DISPATCHED','IN_TRANSIT','PARTIALLY_DELIVERED','COMPLETED_WITH_EXCEPTION','DELIVERED','RETURNED','CANCELLED')
 OR EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=own.id AND (f.handed_over_at IS NOT NULL OR f.status::text IN ('HANDED_OVER','DISPATCHED','RETURN_PENDING')))
 OR EXISTS(SELECT 1 FROM public.fulfillment_orders f JOIN public.shipments s ON s.fulfillment_order_id=f.id WHERE f.parent_order_id=own.id AND (s.picked_up_at IS NOT NULL OR s.delivered_at IS NOT NULL))
 THEN RETURN jsonb_build_object('error','ALREADY_HANDED_OVER'); END IF;
 INSERT INTO public.order_cancellations(order_id,tenant_id,operation_id,actor_id,actor_scope,reason,expected_version)
 VALUES(parent_ref,own.tenant_id,operation_ref,actor,current_setting('app.actor_scope',true),note,expected);
 UPDATE public.orders SET hold_reason='CANCEL_PENDING',version=version+1,updated_at=now() WHERE id=own.id;
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(gen_random_uuid(),own.tenant_id,'TENANT','order',own.id,'order.cancellation_requested',jsonb_build_object('version',1,'orderId',own.id,'tenantId',own.tenant_id,'actorId',actor),now());
 RETURN public.orca_order_cancel_status(parent_ref);
END $$;

CREATE OR REPLACE FUNCTION orca_cancellation_candidates(search_code text,after_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'order_cancel.read'
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.system_job',true),'') IS NOT NULL
  OR public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']) IS NOT TRUE
 THEN RAISE EXCEPTION 'Ops cancellation scope required' USING ERRCODE='42501'; END IF;
 IF search_code IS NOT NULL AND length(search_code)>120 THEN
  RAISE EXCEPTION 'Invalid order search' USING ERRCODE='22023';
 END IF;
 WITH candidates AS (
  SELECT o.id,o.external_order_code,o.status,o.version,o.hold_reason,t.name AS seller_name,
   ARRAY(SELECT DISTINCT w.name FROM public.fulfillment_orders f JOIN public.warehouses w ON w.id=f.warehouse_id
     WHERE f.parent_order_id=o.id ORDER BY w.name) AS warehouses
  FROM public.orders o JOIN public.tenants t ON t.id=o.tenant_id
  WHERE public.orca_cancel_actor(o.id)
   AND o.status::text NOT IN ('DISPATCHED','IN_TRANSIT','PARTIALLY_DELIVERED','COMPLETED_WITH_EXCEPTION','DELIVERED','RETURNED','CANCELLED')
   AND NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id AND
    (f.handed_over_at IS NOT NULL OR f.status::text IN ('HANDED_OVER','DISPATCHED','RETURN_PENDING')))
   AND NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f JOIN public.shipments s ON s.fulfillment_order_id=f.id
    WHERE f.parent_order_id=o.id AND (s.picked_up_at IS NOT NULL OR s.delivered_at IS NOT NULL))
   AND (nullif(search_code,'') IS NULL OR o.external_order_code=search_code)
   AND (after_id IS NULL OR o.id>after_id)
  ORDER BY o.id LIMIT 51
 ), page AS (SELECT * FROM candidates ORDER BY id LIMIT 50)
 SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(jsonb_build_object(
  'id',id,'orderCode',external_order_code,'status',status,'version',version,'holdReason',hold_reason,
  'sellerName',seller_name,'warehouses',warehouses) ORDER BY id) FROM page),'[]'::jsonb),
  'nextCursor',CASE WHEN (SELECT count(*) FROM candidates)>50 THEN (SELECT id FROM page ORDER BY id DESC LIMIT 1) ELSE NULL END)
 INTO result;
 RETURN result;
END $$;
COMMIT;
