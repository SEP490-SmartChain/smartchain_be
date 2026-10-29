BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE order_aggregate_targets(event_id uuid NOT NULL REFERENCES outbox_events(id),order_id uuid NOT NULL REFERENCES orders(id),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(event_id,order_id));
ALTER TABLE order_aggregate_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_aggregate_targets FORCE ROW LEVEL SECURITY;
-- Events are wakeups only. Recompute from committed child/shipment state, so
-- duplicate or late events cannot overwrite a newer parent with their payload.
CREATE FUNCTION orca_rollup_order_events() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE source record; own public.orders; target text; total integer; delivered integer; returned integer; transit integer; handed integer;processed integer:=0;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM'
 OR current_setting('app.system_job',true)<>'order_aggregate' OR current_setting('app.orca_action',true)<>'orders.update'
 OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 THEN RAISE EXCEPTION 'Order aggregate worker required' USING ERRCODE='42501'; END IF;
 FOR source IN SELECT DISTINCT e.id AS event_id,f.parent_order_id,e.created_at
 FROM public.outbox_events e JOIN public.fulfillment_orders f ON f.tenant_id=e.tenant_id
 WHERE e.type IN ('shipment.status_changed','parcel.handed_over')
 AND (e.aggregate_id=f.id OR EXISTS(SELECT 1 FROM public.shipments s WHERE s.id=e.aggregate_id AND s.fulfillment_order_id=f.id))
 AND NOT EXISTS(SELECT 1 FROM public.order_aggregate_targets sent WHERE sent.event_id=e.id AND sent.order_id=f.parent_order_id)
 ORDER BY e.created_at,e.id LIMIT 100 LOOP
  SELECT * INTO own FROM public.orders WHERE id=source.parent_order_id FOR UPDATE;
  INSERT INTO public.order_aggregate_targets(event_id,order_id) VALUES(source.event_id,own.id) ON CONFLICT DO NOTHING;
  IF NOT FOUND OR own.status::text IN ('CANCELLED','RETURNED','DELIVERED') OR own.hold_reason='CANCEL_PENDING' THEN CONTINUE; END IF;
  SELECT count(*),count(*) FILTER(WHERE s.status='DELIVERED'),count(*) FILTER(WHERE s.status='RETURNED'),
   count(*) FILTER(WHERE s.status IN ('PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY')),count(*) FILTER(WHERE f.handed_over_at IS NOT NULL)
  INTO total,delivered,returned,transit,handed FROM public.fulfillment_orders f
  LEFT JOIN LATERAL(SELECT shipment.status FROM public.shipments shipment WHERE shipment.fulfillment_order_id=f.id AND shipment.direction='OUTBOUND'
   AND shipment.booking_state='CONFIRMED' ORDER BY shipment.created_at DESC,shipment.id DESC LIMIT 1) s ON true
  WHERE f.parent_order_id=own.id AND f.status::text<>'CANCELLED';
  target=CASE WHEN total=0 THEN own.status::text WHEN delivered=total THEN 'DELIVERED' WHEN returned=total THEN 'RETURNED'
   WHEN delivered>0 THEN 'PARTIALLY_DELIVERED' WHEN own.status::text='PARTIALLY_DELIVERED' THEN 'PARTIALLY_DELIVERED'
   WHEN transit>0 OR own.status::text='IN_TRANSIT' THEN 'IN_TRANSIT'
   WHEN handed=total OR own.status::text='DISPATCHED' THEN 'DISPATCHED' ELSE own.status::text END;
  IF target<>own.status::text THEN
   UPDATE public.orders SET status=target::public."OrderStatus",version=version+1,updated_at=now() WHERE id=own.id;
   INSERT INTO public.order_status_history(id,tenant_id,order_id,from_status,to_status,actor_scope,system_reference,reason,updated_at)
   VALUES(gen_random_uuid(),own.tenant_id,own.id,own.status,target::public."OrderStatus",'SYSTEM',source.event_id::text,'ALL_CHILD_STATUS_ROLLUP',now());
   INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
   VALUES(gen_random_uuid(),own.tenant_id,'TENANT','order',own.id,'order.status_changed',jsonb_build_object('version',1,'orderId',own.id,'tenantId',own.tenant_id,'status',target),now());
  END IF;
  processed=processed+1;
 END LOOP;
 RETURN processed;
END $$;
REVOKE ALL ON FUNCTION orca_rollup_order_events() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_rollup_order_events() TO orca_worker_app;
COMMIT;
