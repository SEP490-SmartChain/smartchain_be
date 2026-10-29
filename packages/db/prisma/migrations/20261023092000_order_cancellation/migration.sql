BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE order_cancellations (
 order_id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES tenants(id),operation_id uuid NOT NULL,
 actor_id uuid NOT NULL,actor_scope text NOT NULL CHECK(actor_scope IN ('TENANT','PLATFORM')),reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 expected_version integer NOT NULL,status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','EXCEPTION','CANCELLED')),
 code text,lease_token uuid,lease_until timestamptz,next_attempt_at timestamptz NOT NULL DEFAULT now(),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,operation_id),UNIQUE(tenant_id,order_id),FOREIGN KEY(tenant_id,order_id) REFERENCES orders(tenant_id,id)
);
ALTER TABLE order_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_cancellations FORCE ROW LEVEL SECURITY;
-- No direct app table grants: authenticated APIs expose only bounded command views.
CREATE FUNCTION orca_cancel_actor(parent_ref uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT nullif(current_setting('app.system_job',true),'') IS NULL AND
 EXISTS(SELECT 1 FROM public.orders o WHERE o.id=parent_ref AND (
  (current_setting('app.actor_scope',true)='TENANT' AND o.tenant_id::text=current_setting('app.current_tenant',true)
   AND nullif(current_setting('app.platform_user',true),'') IS NULL AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']))
  OR (current_setting('app.actor_scope',true)='PLATFORM' AND nullif(current_setting('app.seller_user',true),'') IS NULL
   AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER'])
   AND EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id)
   AND NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id AND NOT public.orca_warehouse_allowed(f.warehouse_id)))))
$$;
CREATE FUNCTION orca_order_cancel_status(parent_ref uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.order_cancellations;
BEGIN
 IF current_setting('app.orca_action',true) NOT IN ('order_cancel.read','order_cancel.create') OR public.orca_cancel_actor(parent_ref) IS NOT TRUE THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
 SELECT * INTO c FROM public.order_cancellations WHERE order_id=parent_ref;
 RETURN jsonb_build_object('id',parent_ref,'status',coalesce(c.status,'NOT_REQUESTED'),'code',c.code);
END $$;
CREATE FUNCTION orca_request_order_cancel(parent_ref uuid,operation_ref uuid,expected integer,note text) RETURNS jsonb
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
 IF own.status::text IN ('DISPATCHED','IN_TRANSIT','PARTIALLY_DELIVERED','DELIVERED','RETURNED','CANCELLED')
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

CREATE FUNCTION orca_cancel_worker() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND nullif(current_setting('app.platform_user',true),'') IS NULL AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND ((current_setting('app.system_job',true)='cancellation_relay' AND current_setting('app.orca_action',true)='outbox.read')
 OR (current_setting('app.system_job',true)='order_cancellation' AND current_setting('app.orca_action',true)='inventory.update'))
$$;
CREATE FUNCTION orca_claim_cancellations() RETURNS TABLE(order_id uuid,tenant_id uuid,lease_token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.orca_cancel_worker() IS NOT TRUE OR current_setting('app.system_job',true)<>'cancellation_relay' THEN RAISE EXCEPTION 'Cancellation relay required' USING ERRCODE='42501'; END IF;
 RETURN QUERY WITH due AS(SELECT c.order_id FROM public.order_cancellations c WHERE c.status<>'CANCELLED' AND c.next_attempt_at<=now() AND (c.lease_until IS NULL OR c.lease_until<=now()) ORDER BY c.created_at LIMIT 10 FOR UPDATE SKIP LOCKED)
 UPDATE public.order_cancellations c SET lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes',updated_at=now()
 FROM due WHERE due.order_id=c.order_id RETURNING c.order_id,c.tenant_id,c.lease_token;
END $$;
CREATE FUNCTION orca_cancel_scope(seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_cancel_worker() AND current_setting('app.system_job',true)='order_cancellation'
 AND EXISTS(SELECT 1 FROM public.order_cancellations c WHERE c.order_id::text=current_setting('app.job_id',true)
 AND c.tenant_id::text=current_setting('app.current_tenant',true) AND c.status<>'CANCELLED'
 AND c.lease_until>now() AND (seller IS NULL OR seller=c.tenant_id)
 AND (warehouse IS NULL OR EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=c.order_id AND f.warehouse_id=warehouse)))
$$;
CREATE FUNCTION orca_cancel_lease(parent_ref uuid,token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.orca_cancel_scope(NULL,NULL) IS NOT TRUE OR parent_ref::text IS DISTINCT FROM current_setting('app.job_id',true) THEN RETURN false; END IF;
 PERFORM 1 FROM public.orders WHERE id=parent_ref FOR UPDATE;
 RETURN EXISTS(SELECT 1 FROM public.order_cancellations c WHERE c.order_id=parent_ref AND c.lease_token=token AND c.lease_until>now() AND c.status<>'CANCELLED');
END $$;
CREATE FUNCTION orca_defer_cancellation(parent_ref uuid,token uuid,failure text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.orca_cancel_worker() IS NOT TRUE OR current_setting('app.system_job',true)<>'cancellation_relay' THEN RAISE EXCEPTION 'Cancellation relay required' USING ERRCODE='42501'; END IF;
 UPDATE public.order_cancellations SET status='EXCEPTION',code=left(failure,100),next_attempt_at=now()+interval '30 seconds',lease_until=NULL,lease_token=NULL,updated_at=now() WHERE order_id=parent_ref AND lease_token=token;
END $$;
CREATE FUNCTION orca_finish_cancellation(parent_ref uuid,token uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE own public.orders;
BEGIN
 IF public.orca_cancel_lease(parent_ref,token) IS NOT TRUE THEN RAISE EXCEPTION 'Cancellation lease required' USING ERRCODE='42501'; END IF;
 SELECT * INTO own FROM public.orders WHERE id=parent_ref;
 IF EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=own.id AND (f.status::text<>'CANCELLED' OR f.handed_over_at IS NOT NULL))
 OR EXISTS(SELECT 1 FROM public.fulfillment_orders f JOIN public.shipments s ON s.fulfillment_order_id=f.id WHERE f.parent_order_id=own.id AND s.active)
 THEN RAISE EXCEPTION 'Whole order cancellation incomplete' USING ERRCODE='23514'; END IF;
 UPDATE public.orders SET status='CANCELLED',hold_reason=NULL,version=version+1,updated_at=now() WHERE id=own.id;
 UPDATE public.order_cancellations SET status='CANCELLED',code=NULL,lease_until=NULL,lease_token=NULL,updated_at=now() WHERE order_id=own.id;
 INSERT INTO public.order_status_history(id,tenant_id,order_id,from_status,to_status,actor_scope,system_reference,reason,updated_at)
 VALUES(gen_random_uuid(),own.tenant_id,own.id,own.status,'CANCELLED','SYSTEM','cancel:'||own.id::text,'ALL_CHILD_CANCELLATIONS_CONFIRMED',now());
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(gen_random_uuid(),own.tenant_id,'TENANT','order',own.id,'order.cancelled',jsonb_build_object('version',1,'orderId',own.id,'tenantId',own.tenant_id),now());
END $$;

DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure);
 EXECUTE replace(definition,'CREATE OR REPLACE FUNCTION public.orca_resource_allowed(','CREATE FUNCTION public.orca_resource_allowed_before_cancellation(');
END $$;
CREATE OR REPLACE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.system_job',true)='order_cancellation' THEN
  RETURN public.orca_cancel_scope(seller,warehouse) AND (
   (resource IN ('execution','inventory','bin_occupancy','shipment') AND operation IN ('read','update'))
   OR (resource IN ('execution','outbox','inventory') AND operation='create')
   OR (resource='warehouse' AND operation IN ('read','update')) OR (resource='lot' AND operation='read'));
 END IF;
 RETURN public.orca_resource_allowed_before_cancellation(resource,seller,warehouse,operation);
END $$;
-- Preserve all prior policy branches. Only the named worker receives these exact
-- dependency tables; parent and parcel rows are additionally bound to its job.
-- Persist the exact original stock identity for cancellation putbacks, while
-- retaining compatibility with older PUTBACK tasks that derive it from the pick.
ALTER TABLE putaway_tasks DROP CONSTRAINT putaway_source_check;
ALTER TABLE putaway_tasks ADD CONSTRAINT putaway_source_check CHECK (
 (task_kind='INBOUND' AND receiving_record_id IS NOT NULL AND pick_confirmation_id IS NULL AND return_line_id IS NULL AND source_stock_id IS NULL)
 OR (task_kind='PUTBACK' AND pick_confirmation_id IS NOT NULL AND receiving_record_id IS NULL AND return_line_id IS NULL)
 OR (task_kind='RETURN' AND return_line_id IS NOT NULL AND receiving_record_id IS NULL AND pick_confirmation_id IS NULL AND source_stock_id IS NULL)
 OR (task_kind='RELOCATION' AND source_stock_id IS NOT NULL AND receiving_record_id IS NULL AND pick_confirmation_id IS NULL AND return_line_id IS NULL));
DO $$ DECLARE r record;p record;scope text;q text;c text; BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('fulfillment_orders','tenant_id','warehouse_id','rw'),('fulfillment_order_items','tenant_id','warehouse_id','r'),
 ('fulfillment_item_lots','tenant_id','warehouse_id','r'),('pick_confirmations','tenant_id','warehouse_id','r'),
 ('inventory_reservations','tenant_id','warehouse_id','rw'),('inventory_stocks','tenant_id','warehouse_id','rw'),
 ('inventory_transactions','tenant_id','warehouse_id','a'),('inventory_operation_records','tenant_id','warehouse_id','ra'),
 ('bin_occupancies','tenant_id','warehouse_id','raw'),('bin_locations','NULL::uuid','warehouse_id','rw'),
 ('warehouse_zones','NULL::uuid','warehouse_id','r'),('putaway_tasks','tenant_id','warehouse_id','ra'),
 ('shipments','tenant_id','warehouse_id','rw'),('outbox_events','tenant_id','warehouse_id','a')
 ) t(table_name,seller_column,warehouse_column,commands) LOOP
  scope=format('public.orca_cancel_scope(%s,%s)',r.seller_column,r.warehouse_column);
  IF r.table_name='fulfillment_orders' THEN scope=scope||' AND parent_order_id::text=current_setting(''app.job_id'',true)'; END IF;
  IF r.table_name IN ('fulfillment_order_items','inventory_reservations','shipments') THEN scope=scope||' AND EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.id=fulfillment_order_id AND f.parent_order_id::text=current_setting(''app.job_id'',true))'; END IF;
  IF r.table_name='fulfillment_item_lots' THEN scope=scope||' AND EXISTS(SELECT 1 FROM public.fulfillment_order_items i WHERE i.id=fulfillment_item_id)'; END IF;
  IF r.table_name='pick_confirmations' THEN scope=scope||' AND EXISTS(SELECT 1 FROM public.fulfillment_item_lots l WHERE l.id=fulfillment_item_lot_id)'; END IF;
  IF r.table_name='putaway_tasks' THEN scope=scope||' AND task_kind=''PUTBACK'' AND EXISTS(SELECT 1 FROM public.pick_confirmations p WHERE p.id=pick_confirmation_id)'; END IF;
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) q,pg_get_expr(polwithcheck,polrelid) c FROM pg_policy WHERE polrelid=r.table_name::regclass LOOP
   IF strpos(r.commands,p.polcmd::text)=0 THEN CONTINUE; END IF;
   q=format('CASE WHEN current_setting(''app.system_job'',true)=''order_cancellation'' THEN (%s) ELSE (%s) END',scope,coalesce(p.q,'false'));
   c=format('CASE WHEN current_setting(''app.system_job'',true)=''order_cancellation'' THEN (%s) ELSE (%s) END',scope,coalesce(p.c,p.q,'false'));
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING(%s)',p.polname,r.table_name,q);
   ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK(%s)',p.polname,r.table_name,c);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING(%s) WITH CHECK(%s)',p.polname,r.table_name,q,c); END IF;
  END LOOP;
 END LOOP;
END $$;
GRANT SELECT,INSERT ON putaway_tasks TO orca_worker_app;
GRANT SELECT ON pick_confirmations TO orca_worker_app;
GRANT SELECT,UPDATE ON shipments TO orca_worker_app;
REVOKE ALL ON FUNCTION orca_cancel_actor(uuid),orca_order_cancel_status(uuid),orca_request_order_cancel(uuid,uuid,integer,text),orca_cancel_worker(),orca_claim_cancellations(),orca_cancel_scope(uuid,uuid),orca_cancel_lease(uuid,uuid),orca_defer_cancellation(uuid,uuid,text),orca_finish_cancellation(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_cancel_scope(uuid,uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION orca_cancel_actor(uuid),orca_order_cancel_status(uuid),orca_request_order_cancel(uuid,uuid,integer,text) TO app_user;
GRANT EXECUTE ON FUNCTION orca_cancel_worker(),orca_claim_cancellations(),orca_cancel_lease(uuid,uuid),orca_defer_cancellation(uuid,uuid,text),orca_finish_cancellation(uuid,uuid) TO orca_worker_app;
CREATE FUNCTION orca_dispatch_parent_ready(parcel_ref uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE parent_ref uuid; own public.orders;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM'
 OR current_setting('app.system_job',true)<>'dispatch_booking' OR current_setting('app.orca_action',true) NOT IN ('shipment.create','shipment.update')
 OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 THEN RETURN false; END IF;
 SELECT f.parent_order_id INTO parent_ref FROM public.fulfillment_orders f JOIN public.packing_records p ON p.fulfillment_order_id=f.id
 WHERE f.id=parcel_ref AND f.tenant_id::text=current_setting('app.current_tenant',true) AND p.id::text=current_setting('app.job_id',true);
 SELECT * INTO own FROM public.orders WHERE id=parent_ref FOR UPDATE;
 RETURN own.id IS NOT NULL AND own.status::text IN ('ALLOCATED','DISPATCHED') AND own.hold_reason IS NULL;
END $$;
REVOKE ALL ON FUNCTION orca_dispatch_parent_ready(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_dispatch_parent_ready(uuid) TO orca_worker_app;
COMMIT;
